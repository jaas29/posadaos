import type { LocalDate } from "@/contracts/dates";
import { createImportService } from "@/modules/migration";
import { createPropertyConfigService, listRoomTypes } from "@/modules/property";
import { createDatabaseRateRepository, createRateService } from "@/modules/rates";
import {
  toSourceDate,
  workbookWithRooms,
  type FixtureRow,
} from "../../../tests/fixtures/cloudbeds-xlsx";
import { TYPES, VOLCAN, type signedIn } from "../../../tests/integration/helpers";
import { channelPlanCode, expectOk } from "./local";

export type Staff = Awaited<ReturnType<typeof signedIn>>;
export type Night = (offset: number) => LocalDate;

const firstNames = [
  "Amalia",
  "Bruno",
  "Camila",
  "Damián",
  "Eva",
  "Gael",
  "Inés",
  "Julia",
  "Lía",
  "Nicolás",
  "Olivia",
  "Pablo",
  "Renata",
  "Santiago",
  "Valeria",
];
const lastNames = [
  "Aguilar",
  "Alvarado",
  "Arias",
  "Chaves",
  "Cordero",
  "Espinoza",
  "Hidalgo",
  "Méndez",
  "Montero",
  "Mora",
  "Porras",
  "Rivera",
  "Salas",
  "Vargas",
];

export function seededRandom() {
  let state = 16027;
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * max);
  };
}

export function guestName(random: ReturnType<typeof seededRandom>) {
  return `${firstNames[random(firstNames.length)]} ${lastNames[random(lastNames.length)]}`;
}

export async function configureHotel({ client, actor }: Staff, night: Night) {
  const property = createPropertyConfigService(client, actor);
  const ok = expectOk;
  ok(
    await property.updateProfile({
      name: "Hotel Demo Volcán",
      timezone: "America/Costa_Rica",
      defaultCurrency: "CRC",
      checkInTime: "15:00",
      checkOutTime: "11:00",
    }),
    "Perfil",
  );
  ok(
    await property.saveRoomType({
      code: "JAR",
      name: "Habitación Jardín",
      maxOccupancy: 2,
      sortOrder: 4,
      active: true,
    }),
    "Tipo Jardín",
  );
  const garden = (await listRoomTypes(client, VOLCAN)).find((type) => type.code === "JAR")!;
  for (const [roomTypeId, code, name, sortOrder] of [
    [TYPES.standard, "104", "Estándar 104", 4],
    [TYPES.standard, "105", "Estándar 105", 5],
    [TYPES.family, "C3", "Cabina 3", 6],
    [TYPES.family, "C4", "Cabina 4", 7],
    [TYPES.suite, "S2", "Suite Mirador", 8],
    [garden.id, "J1", "Jardín 1", 9],
    [garden.id, "J2", "Jardín 2", 10],
    [garden.id, "J3", "Jardín 3", 11],
  ] as const) {
    ok(
      await property.saveRoom({ roomTypeId, code, name, sortOrder, active: true }),
      `Habitación ${code}`,
    );
  }
  const types = await listRoomTypes(client, VOLCAN);
  const rates = createRateService({
    actor,
    roomTypes: types,
    repository: createDatabaseRateRepository(client, { propertyIsFixture: true }),
  });
  const reason = "Tarifas ficticias para la clase";
  const plan = async (code: string, name: string, currency: string, base: number[]) => {
    const { ratePlanId, revision } = ok(
      await rates.configurePlan({
        code,
        name,
        currency,
        chargesStatus: "configured",
        charges: [],
        stayLengthBasis: "arrival_night",
        idempotencyKey: `clase-plan-${code}`,
        reason,
      }),
      name,
    );
    let expectedRevision = revision;
    for (const [index, roomTypeId] of types.map(({ id }) => id).entries()) {
      if (base[index] === undefined) continue;
      const windows =
        currency === "INR"
          ? [{ from: 0, to: 7, multiplier: 100, minStay: 1 }]
          : [
              { from: 0, to: 21, multiplier: 100, minStay: 1 },
              { from: 21, to: 38, multiplier: 125, minStay: 1 },
              { from: 38, to: 71, multiplier: 110, minStay: 1 },
              { from: 71, to: 90, multiplier: 105, minStay: 2 },
            ];
      for (const { from, to, multiplier, minStay } of windows) {
        const changed = ok(
          await rates.changeRates({
            ratePlanId,
            roomTypeId,
            expectedRevision,
            reason,
            from: night(from),
            to: night(to),
            idempotencyKey: `clase-tarifa-${code}-${index}-${from}`,
            patch: {
              amountMinor: String(base[index]! * multiplier),
              includedOccupancy: 2,
              minStay,
            },
          }),
          `Tarifas ${code}`,
        );
        expectedRevision = changed.revision;
      }
    }
    return ratePlanId;
  };
  const crc = await plan(
    "CLASE-CRC",
    "Flexible · colones",
    "CRC",
    [43_000, 69_000, 83_000, 55_000],
  );
  ok(await property.setCurrency({ currency: "INR", scale: 2 }), "Moneda del sandbox Aiosell");
  await plan(channelPlanCode, "Canal de aula · INR (simulado)", "INR", [6200]);

  const { error } = await client.rpc("save_direct_booking_settings", {
    p_property_id: VOLCAN,
    p_revision: 0,
    p_enabled: true,
    p_booking_status: "pending",
    p_rate_plan_id: crc,
    p_max_rooms: 3,
    p_max_nights: 14,
    p_acknowledge: true,
    p_policies: {
      es: {
        cancellation: "Cancelación sin cargo hasta 72 horas antes de la llegada.",
        checkin: "Entrada desde las 15:00. Salida hasta las 11:00.",
        deposit: "Pago al llegar al hotel.",
        privacy: "Demostración de aula. Ingrese únicamente datos inventados.",
      },
      en: {
        cancellation: "Free cancellation up to 72 hours before arrival.",
        checkin: "Check-in from 3 pm. Check-out by 11 am.",
        deposit: "Pay on arrival.",
        privacy: "Classroom demonstration. Use fictional details only.",
      },
    },
    p_rooms: Object.fromEntries(
      types.map((type, index) => [
        type.id,
        {
          sell: true,
          photo: "",
          es: [
            "Una base tranquila para explorar el volcán.",
            "Espacio para toda la familia y desayuno incluido.",
            "Vistas del volcán desde la terraza.",
            "Una habitación luminosa junto al jardín.",
          ][index],
          en: "A comfortable room at the fictional Hotel Demo Volcán.",
        },
      ]),
    ),
  });
  if (error) throw new Error(`Reservas directas: ${error.message}`);
  const rooms = types.flatMap((type) =>
    type.rooms.map((room) => ({
      ...room,
      typeId: type.id,
      typeName: type.name,
    })),
  );
  return { rooms, rates, crc };
}

type Hotel = Awaited<ReturnType<typeof configureHotel>>;
export type Room = Hotel["rooms"][number];

export async function importHistory(owner: Staff, rooms: Room[], night: Night) {
  const random = seededRandom();
  const rows: FixtureRow[] = [];
  const sources = ["Sitio web", "Booking.com", "Expedia", "Airbnb", "Teléfono"];
  function row(room: Room, start: number, end: number, status: string, name = guestName(random)) {
    const sequence = rows.length + 1;
    const total = (end - start) * (75 + random(100));
    const paid = status === "No Show" || status === "Cancelado" ? 0 : total;
    return {
      name,
      id: `CB-CLASE-${String(sequence).padStart(3, "0")}`,
      email: `archivo-${sequence}@volcan.example.test`,
      booked: toSourceDate(night(start - 8 - random(40))),
      arrival: toSourceDate(night(start)),
      departure: toSourceDate(night(end)),
      nights: String(end - start),
      adults: "2",
      children: "0",
      status,
      category: room.typeName,
      rooms: room.code,
      total,
      paid,
      balance: total - paid,
      source: sources[random(sources.length)]!,
    };
  }
  for (const room of rooms) {
    const current = (
      {
        "102": [0, "Hospedado", "Maya Ficticia Arias"],
        "103": [2, "Hospedado", "Inés Ficticia Solano"],
        "104": [0, "Hospedado", "Nicolás Ficticio Salas"],
        C1: [0, "Hospedado", "Familia Ficticia Hidalgo"],
        S1: [1, "Hospedado", "Bruno Ficticio Rojas"],
      } as const
    )[room.code as "102" | "103" | "104" | "C1" | "S1"];
    const limit = current ? -3 : 0;
    for (let start = -90 + random(3); start < limit;) {
      const end = Math.min(start + 3 + random(5), limit);
      rows.push(row(room, start, end, "Checked Out"));
      start = end + 1 + random(4);
    }
    if (current) rows.push(row(room, -3, current[0], current[1], current[2]));
  }
  const standard = rooms.find(({ code }) => code === "101")!;
  for (const [offset, status] of [
    [-14, "No Show"],
    [-5, "No Show"],
    [-3, "Cancelado"],
    [13, "Cancelado"],
  ] as const) {
    rows.push({ ...row(standard, offset, offset + 2, status), rooms: undefined });
  }
  rows.push({
    ...row(standard, -12, -9, "Confirmado", "Ana Ficticia Sinfecha"),
    arrival: undefined,
  });
  // Unmapped category with no room column value, intentionally sent to staff review.
  rows.push({
    ...row(standard, 8, 11, "Confirmado", "Tomás Ficticio Miranda"),
    category: "Paquete Bosque y Río",
    rooms: undefined,
  });
  const imports = createImportService(owner.client, owner.actor);
  const { token } = expectOk(
    await imports.stage("cloudbeds-volcan-clase.xlsx", workbookWithRooms(rows)),
    "Cargar archivo ficticio",
  );
  const batch = expectOk(
    await imports.apply(
      token,
      { currency: "USD", categoryMap: {}, exportDate: night(0) },
      "clase-import-historial",
    ),
    "Aplicar importación",
  );
  if (batch.created !== rows.length - 2 || batch.quarantined !== 2) {
    throw new Error(`Se esperaban dos filas en revisión: ${JSON.stringify(batch)}`);
  }
  return batch;
}
