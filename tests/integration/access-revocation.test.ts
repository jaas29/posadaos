// Coordinator-owned access foundation check. A cached Actor/JWT is not authority
// after property membership is revoked in the database.
import { afterAll, beforeAll, expect, it } from "vitest";
import { addDays } from "@/contracts/dates";
import {
  adminDb,
  clearReservations,
  count,
  futureNight,
  newKey,
  signedIn,
  stay,
  TYPES,
  USERS,
  VOLCAN,
} from "./helpers";

const db = adminDb();

beforeAll(async () => {
  await clearReservations(db);
});

afterAll(async () => {
  await clearReservations(db);
  await db.end();
});

it("revocation denies a retained session and cached actor without affecting another member", async () => {
  const revoked = await signedIn(USERS.reception);
  const owner = await signedIn(USERS.owner);
  const arrival = futureNight(owner.actor, 700);
  const departure = addDays(arrival, 2);
  const first = await owner.service.createReservation({
    idempotencyKey: newKey("revocation-visible-before"),
    guest: { fullName: "Registro sintético de control" },
    items: [stay(TYPES.standard, arrival, departure)],
  });
  expect(first.status).toBe("ok");
  if (first.status !== "ok") throw new Error("No se creó la reserva de control.");
  expect((await revoked.service.getReservation(first.data.reservationId)).status).toBe("ok");

  await db.query("update public.memberships set active=false where property_id=$1 and user_id=$2", [
    VOLCAN,
    revoked.actor.userId,
  ]);
  try {
    // Deliberately retain the authenticated client and module's old Actor.
    expect(revoked.actor.permissions.has("reservations.manage")).toBe(true);
    const hidden = await revoked.client.from("reservations").select("id");
    expect(hidden.error).toBeNull();
    expect(hidden.data).toEqual([]);
    expect((await revoked.service.getReservation(first.data.reservationId)).status).toBe(
      "not_found",
    );
    const denied = await revoked.service.createReservation({
      idempotencyKey: newKey("revocation-denied"),
      guest: { fullName: "No debe guardarse" },
      items: [stay(TYPES.family, arrival, departure)],
    });
    expect(denied).toMatchObject({ status: "denied", code: "permission_denied" });
    expect(await count(db, "reservations")).toBe(1);
    expect(await count(db, "guests")).toBe(1);
    expect((await owner.service.getReservation(first.data.reservationId)).status).toBe("ok");
  } finally {
    await db.query(
      "update public.memberships set active=true where property_id=$1 and user_id=$2",
      [VOLCAN, revoked.actor.userId],
    );
    await revoked.client.auth.signOut();
    await owner.client.auth.signOut();
  }
});
