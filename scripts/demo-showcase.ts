import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { addDays, localToday } from "@/contracts/dates";
import type { ReservationSource } from "@/contracts/reservations";
import { createExperienceService } from "@/modules/experiences";
import { createFinanceService } from "@/modules/finance";
import { createMessagingService } from "@/modules/messaging";
import { createOperationsService } from "@/modules/operations";
import { createReportingService } from "@/modules/reporting";
import { createGuestService } from "@/modules/reservations";
import { USERS, VOLCAN, adminDb, signedIn, stay } from "../tests/integration/helpers";
import { ingest } from "../tests/integration/messaging-schema";
import {
  configureHotel,
  guestName,
  importHistory,
  seededRandom,
  type Room,
} from "./lib/demo/hotel";
import { ROOT, expectOk as ok, featuredGuest, guardDemo } from "./lib/demo/local";

async function main() {
  const origin = guardDemo();
  const reset = spawnSync(process.execPath, [resolve(ROOT, "scripts/demo-reset.mjs")], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (reset.status !== 0) throw new Error("No se pudo restablecer el slot 16.");

  const owner = await signedIn(USERS.owner);
  const reception = await signedIn(USERS.reception);
  const today = localToday(owner.actor.property.timezone);
  const night = (offset: number) => addDays(today, offset);
  const { rooms, rates, crc } = await configureHotel(owner, night);
  const room = (code: string) => {
    const found = rooms.find((item) => item.code === code);
    if (!found) throw new Error(`Falta la habitación ${code}`);
    return found;
  };
  console.log(`Hotel Demo Volcán · ${rooms.length} habitaciones · ${today}`);
  const batch = await importHistory(owner, rooms, night);
  console.log(
    `Cloudbeds XLSX · ${batch.created} reservas importadas · ${batch.quarantined} filas en revisión`,
  );

  const operations = createOperationsService(reception.client, reception.actor, reception.service);
  ok(
    await owner.service.setInventoryBlock({
      blocked: true,
      roomId: room("J3").id,
      arrival: today,
      departure: night(6),
      idempotencyKey: "clase-bloqueo-j3",
      reason: "Pintura y revisión de humedad · fuera de servicio",
    }),
    "Bloquear Jardín 3",
  );

  const random = seededRandom();
  let bookingCount = 0;
  const sources: ReservationSource[] = [
    "direct",
    "booking_com",
    "direct",
    "expedia",
    "other",
    "phone",
    "booking_com",
  ];
  async function createBooking(
    assigned: Room[],
    start: number,
    end: number,
    name: string,
    source: ReservationSource,
  ) {
    const sequence = ++bookingCount;
    const guest = {
      fullName: name,
      email: `reserva-${sequence}@volcan.example.test`,
      phone: `+506 0000 ${String(sequence).padStart(4, "0")}`,
    };
    const items = await Promise.all(
      assigned.map(async (assignedRoom) => {
        const item = stay(assignedRoom.typeId, night(start), night(end), {
          roomId: assignedRoom.id,
        });
        const quote = ok(await rates.quote({ ...item, ratePlanId: crc }), `Cotizar ${name}`);
        if (quote.outcome !== "quoted")
          throw new Error(`Sin cotización para ${name}: ${JSON.stringify(quote)}`);
        return {
          ...item,
          ratePlanId: crc,
          currency: quote.currency,
          acceptedTotalMinor: quote.total.amountMinor,
          acceptedRatePlanRevision: quote.ratePlanRevision,
          acceptedPriceAcknowledged: true,
        };
      }),
    );
    const booking = ok(
      await reception.service.createReservation({
        idempotencyKey: `clase-reserva-${sequence}`,
        source,
        notes: source === "other" ? "Canal de origen: Airbnb · reserva ficticia" : undefined,
        guest,
        items,
      }),
      `Crear reserva ${name}`,
    );
    return {
      ...booking,
      guest,
      currency: items[0]!.currency,
      chargeMinor: items.reduce((total, item) => total + BigInt(item.acceptedTotalMinor), 0n),
    };
  }

  const featured = await createBooking([room("101")], 0, 3, featuredGuest, "direct");
  const group = await createBooking(
    [room("C1"), room("C2")],
    0,
    4,
    "Familia Ficticia Vega",
    "direct",
  );
  const arrivals = [
    featured,
    group,
    await createBooking([room("J1")], 0, 3, "Lara Ficticia Morales", "expedia"),
    await createBooking([room("S2")], 0, 4, "Julián Ficticio Pizarro", "booking_com"),
  ];
  await createBooking(
    [room("102"), room("103"), room("104")],
    4,
    8,
    "Grupo Senderos de Aula",
    "direct",
  );
  await createBooking([room("J2"), room("J3")], 8, 12, "Retiro Ficticio Bruma", "other");
  const startByRoom: Record<string, number> = {
    "101": 4,
    "102": 9,
    "103": 9,
    "104": 9,
    "105": 1,
    C1: 5,
    C2: 5,
    C3: 1,
    C4: 0,
    S1: 2,
    S2: 5,
    J1: 4,
    J2: 13,
    J3: 13,
  };
  await createBooking([room("102")], 1, 4, "Irene Ficticia Ureña", "booking_com");
  await createBooking([room("104")], 1, 4, "Simón Ficticio Robles", "direct");
  await createBooking([room("J2")], 1, 7, "Sara Ficticia Marín", "expedia");
  const ledgerBookings = [...arrivals];
  for (const assignedRoom of rooms) {
    for (let start = startByRoom[assignedRoom.code]!; start < 60;) {
      const end = Math.min(start + 3 + random(4), 60);
      const source = sources[random(sources.length)]!;
      const booking = await createBooking([assignedRoom], start, end, guestName(random), source);
      if (start <= 5) ledgerBookings.push(booking);
      start = end + 1 + random(3);
    }
  }

  const finance = createFinanceService(reception.client, reception.actor);
  for (const [i, booking] of ledgerBookings.entries()) {
    const { folioId } = ok(
      await finance.openFolio({
        idempotencyKey: `clase-folio-${i}`,
        reservationId: booking.reservationId,
        currency: booking.currency,
      }),
      "Abrir folio",
    );
    const entry = {
      folioId,
      currency: booking.currency,
      reason: "Movimiento ficticio registrado en recepción",
    };
    ok(
      await finance.postEntry({
        ...entry,
        idempotencyKey: `clase-cargo-${i}`,
        kind: "charge",
        amountMinor: booking.chargeMinor.toString(),
        description: "Alojamiento · tarifa aceptada",
      }),
      "Registrar alojamiento",
    );
    if (i % 3 !== 2) {
      const amount = i % 3 === 0 ? booking.chargeMinor / 2n : booking.chargeMinor;
      ok(
        await finance.postEntry({
          ...entry,
          idempotencyKey: `clase-pago-${i}`,
          kind: "payment",
          amountMinor: amount.toString(),
          description: i % 3 === 0 ? "Anticipo por transferencia" : "Pago en recepción",
          paymentMethod: i % 3 === 0 ? "bank" : "cash",
        }),
        "Registrar pago manual",
      );
    }
  }
  for (const [i, code, state] of [
    [1, "101", "dirty"],
    [2, "102", "dirty"],
    [3, "104", "dirty"],
    [4, "C1", "dirty"],
    [5, "C2", "clean"],
    [6, "C4", "clean"],
    [7, "J1", "clean"],
    [8, "S2", "clean"],
  ] as const) {
    ok(
      await operations.recordRoomReadiness({
        roomId: room(code).id,
        state,
        idempotencyKey: `clase-limpieza-${i}`,
        reason: state === "dirty" ? "Pendiente de limpieza de salida" : "Habitación revisada",
      }),
      "Actualizar limpieza",
    );
  }
  for (const [index, code, kind, due, title] of [
    [1, "101", "cleaning", 0, "Preparar 101 para la llegada de Elena"],
    [2, "102", "cleaning", 0, "Cambio de ropa tras salida"],
    [3, "C1", "cleaning", 0, "Preparar cuna para familia Vega"],
    [4, "J2", "cleaning", -1, "Reposición de toallas y amenidades"],
    [5, "J3", "maintenance", -2, "Revisar humedad y pintar Jardín 3"],
    [6, "S1", "maintenance", 1, "Revisar grifería de la terraza"],
  ] as const) {
    ok(
      await operations.createTask({
        kind,
        dueDate: night(due),
        roomId: room(code).id,
        title,
        idempotencyKey: `clase-tarea-${index}`,
      }),
      title,
    );
  }

  const experiences = createExperienceService(reception.client, reception.actor, {
    finance,
    reservations: reception.service,
  });
  for (const [index, booking, item, day, time] of [
    [1, featured, "1", 1, "08:00"],
    [2, group, "2", 2, "15:30"],
    [3, arrivals[2]!, "4", 0, "13:20"],
    [4, arrivals[3]!, "3", 2, "09:30"],
  ] as const) {
    const experience = ok(
      await experiences.request({
        reservationId: booking.reservationId,
        itemId: `51000000-0000-4000-8000-00000000000${item}`,
        serviceDate: night(day),
        startTime: time,
        pax: 2,
        idempotencyKey: `clase-experiencia-${index}`,
      }),
      "Solicitar experiencia",
    );
    if (index < 3) {
      ok(
        await experiences.confirm({
          bookingId: experience.bookingId,
          expectedRevision: experience.revision,
          supplierReference: `FICTICIO-${index}`,
          idempotencyKey: `clase-confirmar-experiencia-${index}`,
        }),
        "Confirmar experiencia ficticia",
      );
    }
  }

  const messaging = createMessagingService(reception.client, reception.actor, {
    guests: createGuestService(reception.client, reception.actor),
  });
  const db = adminDb();
  try {
    for (const [i, booking, channel, body] of [
      [
        1,
        group,
        "whatsapp",
        "Hola, ¿podemos dejar las maletas antes de la hora de entrada? Viajamos con dos niños.",
      ],
      [2, featured, "email", "Llegaré a las 17:30. ¿La caminata al mirador sale de recepción?"],
      [3, arrivals[2]!, "whatsapp", "El vuelo llega a las 12:35. ¿Dónde encuentro el transporte?"],
    ] as const) {
      const delivery = await ingest(db, {
        propertyId: VOLCAN,
        channel,
        eventKey: `clase-mensaje-${i}`,
        conversationId: `clase-hilo-${i}`,
        messageId: `clase-mensaje-${i}-1`,
        body,
        senderDisplay: booking.guest.fullName,
        senderAddress: channel === "email" ? booking.guest.email : booking.guest.phone,
        attachments: [],
        occurredAt: new Date(`${today}T13:0${i}:00Z`).toISOString(),
      });
      const thread = ok(
        await messaging.getThread(delivery.thread_id),
        "Leer conversación ficticia",
      );
      const reservation = ok(
        await reception.service.getReservation(booking.reservationId),
        "Leer huésped",
      );
      ok(
        await messaging.linkThread({
          idempotencyKey: `clase-vincular-hilo-${i}`,
          threadId: thread.id,
          expectedRevision: thread.revision,
          reservationId: reservation.id,
          guestId: reservation.guest.id,
        }),
        "Vincular conversación con la estadía",
      );
    }
  } finally {
    await db.end();
  }

  const reports = createReportingService(owner.client, owner.actor);
  const { operational, revenue } = ok(
    await reports.getMetricReport({ from: night(-7), to: night(22), on: today }),
    "Verificar reportes",
  );
  const past = ok(
    await reports.getMetricReport({ from: night(-90), to: today, on: today }),
    "Verificar ocupación histórica",
  );
  const future = ok(
    await reports.getMetricReport({ from: today, to: night(60), on: today }),
    "Verificar ocupación futura",
  );
  for (const period of [past, future]) {
    const { soldRoomNights, availableRoomNights } = period.occupancy;
    const share = soldRoomNights / availableRoomNights;
    if (!Number.isFinite(share) || share < 0.55 || share > 0.8) {
      throw new Error(`Ocupación fuera de la meta: ${share}`);
    }
    console.log(`Ocupación ${period.range.from} → ${period.range.to}: ${Math.round(share * 100)}%`);
  }
  if (
    !operational.arrivals.rooms ||
    !operational.departures.rooms ||
    !operational.inHouse.rooms ||
    !revenue.length
  ) {
    throw new Error("Hoy o Reportes no tienen los datos esperados.");
  }
  console.log(
    `${bookingCount} reservas nuevas · Hoy: ${operational.arrivals.rooms} llegadas, ${operational.departures.rooms} salidas, ${operational.inHouse.rooms} en casa (habitaciones)`,
  );
  console.log(
    `Hoy: ${origin}/hoy\nFolio: ${origin}/folios/reserva/${featured.reservationId}\nImportación: ${origin}/importar/lotes/${batch.batchId}\nReportes: ${origin}/reportes?desde=${night(-7)}&hasta=${night(21)}&fecha=${today}\nReservas directas: ${origin}/reservar/demo-volcan`,
  );
}

await main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
