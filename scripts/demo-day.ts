// pnpm demo:day — fills THIS slot's disposable database with a fictional "today" so the Hoy
// screen has something to show. Destructive: runs demo:reset first. Local only.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { addDays, localToday } from "@/contracts/dates";
import { createFinanceService } from "@/modules/finance";
import { createOperationsService } from "@/modules/operations";
import { createStayService } from "@/modules/reservations";
import {
  ROOMS,
  TYPES,
  USERS,
  VOLCAN,
  adminDb,
  assertLocal,
  newKey,
  signedIn,
  stay,
} from "../tests/integration/helpers";
import { ingest } from "../tests/integration/messaging-schema";

const ROOT = resolve(import.meta.dirname, "..");
const ROOM = {
  std101: ROOMS.std101,
  std102: "30000000-0000-4000-8000-000000000002",
  std103: "30000000-0000-4000-8000-000000000003",
  c1: ROOMS.family1,
  c2: "30000000-0000-4000-8000-000000000005",
  s1: "30000000-0000-4000-8000-000000000006",
};

async function main() {
  const url = process.env.POSADA_LOCAL_DB_URL;
  if (!url) throw new Error("POSADA_LOCAL_DB_URL no está definido; ejecute `pnpm db:start`.");
  assertLocal(url);
  const reset = spawnSync(process.execPath, [resolve(ROOT, "scripts", "demo-reset.mjs")], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (reset.status !== 0) throw new Error("demo:reset falló");

  const today = localToday("America/Costa_Rica");
  const owner = await signedIn(USERS.owner);
  const finance = createFinanceService(owner.client, owner.actor);
  const operations = createOperationsService(owner.client, owner.actor, owner.service);
  const stays = createStayService(owner.client, owner.actor, finance);

  const bookings = [
    { guest: "Familia Ejemplo Rojas", type: TYPES.family, room: ROOM.c1, nights: 4 },
    { guest: "Elena Ejemplo Quesada", type: TYPES.family, room: ROOM.c2, nights: 2 },
    { guest: "Diego Ficticio Castro", type: TYPES.standard, room: ROOM.std101, nights: 2 },
    { guest: "Sofía Prueba Vargas", type: TYPES.suite, room: ROOM.s1, nights: 3 },
  ];
  const ids: string[] = [];
  for (const [i, b] of bookings.entries()) {
    const created = await owner.service.createReservation({
      idempotencyKey: newKey("demo-day"),
      source: i % 2 ? "direct" : "phone",
      guest: { fullName: b.guest, email: `huesped${i + 1}@example.test` },
      items: [stay(b.type, today, addDays(today, b.nights), { roomId: b.room })],
    });
    if (created.status !== "ok") throw new Error(JSON.stringify(created));
    ids.push(created.data.reservationId);
  }

  for (const [room, state, reason] of [
    [ROOM.c1, "dirty", "Pendiente de limpieza (dato ficticio)"],
    [ROOM.std101, "dirty", "Pendiente de limpieza (dato ficticio)"],
    [ROOM.std102, "dirty", "Pendiente de limpieza (dato ficticio)"],
    [ROOM.c2, "clean", "Revisada (dato ficticio)"],
    [ROOM.s1, "clean", "Revisada (dato ficticio)"],
    [ROOM.std103, "clean", "Revisada (dato ficticio)"],
  ] as const) {
    const result = await operations.recordRoomReadiness({
      idempotencyKey: newKey("demo-day"),
      roomId: room,
      state,
      reason,
    });
    if (result.status !== "ok") throw new Error(JSON.stringify(result));
  }

  const elena = await owner.service.getReservation(ids[1]!);
  if (elena.status !== "ok") throw new Error(JSON.stringify(elena));
  const checkIn = await stays.checkIn({
    reservationId: ids[1]!,
    expectedRevision: elena.data.revision,
    idempotencyKey: newKey("demo-day"),
  });
  if (checkIn.status !== "ok") throw new Error(JSON.stringify(checkIn));

  const folio = await finance.openFolio({
    idempotencyKey: newKey("demo-day"),
    reservationId: ids[0]!,
    currency: "USD",
  });
  if (folio.status !== "ok") throw new Error(JSON.stringify(folio));
  const charge = await finance.postEntry({
    idempotencyKey: newKey("demo-day"),
    folioId: folio.data.folioId,
    kind: "charge",
    currency: "USD",
    reason: "Dato ficticio de demostración",
    amountMinor: "18000",
    description: "Saldo de la estadía (dato ficticio)",
  });
  if (charge.status !== "ok") throw new Error(JSON.stringify(charge));

  const db = adminDb();
  try {
    await ingest(db, {
      propertyId: VOLCAN,
      channel: "whatsapp",
      eventKey: "demo-day-wa-1",
      conversationId: "demo-day-wa-1",
      messageId: "demo-day-wa-1-a",
      body: "¿Podemos llegar a las 11 de la mañana? Venimos con los niños.",
      senderDisplay: "Familia Ejemplo Rojas",
      senderAddress: "+506 0000 0001",
      attachments: [],
      occurredAt: new Date(Date.now() - 45 * 60_000).toISOString(),
    });
  } finally {
    await db.end();
  }
  console.log("Listo: datos ficticios de hoy cargados. Abra /hoy.");
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
