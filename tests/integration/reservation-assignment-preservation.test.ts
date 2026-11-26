import { afterAll, beforeAll, expect, it } from "vitest";
import { addDays } from "@/contracts/dates";
import {
  adminDb,
  clearReservations,
  futureNight,
  newKey,
  ROOMS,
  signedIn,
  stay,
  TYPES,
  USERS,
} from "./helpers";

const db = adminDb();
beforeAll(() => clearReservations(db));
afterAll(async () => {
  await clearReservations(db);
  await db.end();
});

it("a notes/occupancy edit retains an existing room-move partition", async () => {
  const staff = await signedIn(USERS.reception);
  const arrival = futureNight(staff.actor, 800);
  const departure = addDays(arrival, 4);
  const created = await staff.service.createReservation({
    idempotencyKey: newKey("preserve-create"),
    guest: { fullName: "Grupo sintético" },
    items: [stay(TYPES.standard, arrival, departure, { roomId: ROOMS.std101 })],
  });
  expect(created.status).toBe("ok");
  if (created.status !== "ok") throw new Error("No se creó la reserva.");
  const original = await staff.service.getReservation(created.data.reservationId);
  if (original.status !== "ok") throw new Error("Falta la reserva.");
  const segments = [
    { roomId: ROOMS.std101, arrival, departure: addDays(arrival, 2) },
    { roomId: "30000000-0000-4000-8000-000000000002", arrival: addDays(arrival, 2), departure },
  ];
  const assigned = await staff.service.assignReservation({
    reservationId: original.data.id,
    expectedRevision: original.data.revision,
    idempotencyKey: newKey("preserve-move"),
    reason: "Movimiento solicitado",
    stayItemId: original.data.items[0]!.id,
    segments,
  });
  expect(assigned.status).toBe("ok");
  if (assigned.status !== "ok") throw new Error("No se asignaron habitaciones.");
  const changed = await staff.service.changeReservation({
    reservationId: original.data.id,
    expectedRevision: assigned.data.revision,
    idempotencyKey: newKey("preserve-notes"),
    reason: "Actualizar nota y ocupación",
    notes: "Llegada confirmada por teléfono",
    items: [
      {
        id: original.data.items[0]!.id,
        ...stay(TYPES.standard, arrival, departure, { adults: 1 }),
        roomId: "",
      },
    ],
  });
  expect(changed.status).toBe("ok");
  const current = await staff.service.getReservation(original.data.id);
  if (current.status !== "ok") throw new Error("Falta el detalle actualizado.");
  expect(current.data.notes).toBe("Llegada confirmada por teléfono");
  expect(current.data.items[0]!.assignments).toEqual(segments);
  expect(current.data.items[0]!.adults).toBe(1);
  await staff.client.auth.signOut();
});
