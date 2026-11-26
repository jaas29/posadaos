// Destructive opt-in migration rehearsal, guarded to P02's disposable slot only.
// node --env-file-if-exists=.env.local --import tsx tests/integration/p02-upgrade.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, slotConfig } from "../../scripts/lib/local-env.mjs";
import { addDays } from "../../src/contracts/dates.ts";
import { adminDb, futureNight, newKey, ROOMS, signedIn, TYPES, USERS, VOLCAN } from "./helpers.ts";

assert.equal(slotConfig().slot, 2, "This rehearsal owns only slot 2.");
assert.equal(process.env.POSADA_ENV_MODE, "local");
assert.equal(new URL(process.env.POSADA_LOCAL_DB_URL).port, "55042");
assert.equal(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).port, "55041");
assert.ok(["localhost", "127.0.0.1"].includes(new URL(process.env.POSADA_LOCAL_DB_URL).hostname));
assert.ok(
  !existsSync(resolve(ROOT, "supabase/.temp/project-ref")),
  "Remote project link is forbidden.",
);
function cli(...args) {
  const result = spawnSync(process.execPath, ["scripts/supabase.mjs", "cli", ...args], {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env,
  });
  assert.equal(result.status, 0, `Supabase ${args.join(" ")} failed`);
}
function ok(result) {
  assert.equal(result.status, "ok", JSON.stringify(result));
  return result.data;
}
cli("db", "reset", "--local", "--version", "20261030120000");
const who = await signedIn(USERS.reception);
const arrival = futureNight(who.actor, 0),
  departure = addDays(arrival, 3);
const legacyRequest = {
  p_property_id: VOLCAN,
  p_idempotency_key: newKey("upgrade"),
  p_source: "import",
  p_notes: "Evidencia P01 sintética",
  p_guest: { full_name: "Huésped de actualización", email: "upgrade@example.test", phone: null },
  p_items: [
    { room_type_id: TYPES.standard, room_id: null, arrival, departure, adults: 1, children: 0 },
    {
      room_type_id: TYPES.family,
      room_id: ROOMS.family1,
      arrival,
      departure,
      adults: 2,
      children: 1,
    },
  ],
};
const created = await who.client.rpc("create_reservation", legacyRequest);
assert.equal(created.error, null);
const id = created.data.reservation_id;
const db = adminDb();
try {
  await db.query(
    "update public.reservations set source_reference='synthetic-P01-original' where id=$1",
    [id],
  );
  await db.query(
    `insert into public.financial_entries(property_id,folio_id,kind,amount_minor,currency,description,source,source_reference)
    select property_id,id,'payment',12345,currency,'Historia P01 sintética','import','synthetic-upgrade-payment' from public.folios where reservation_id=$1`,
    [id],
  );
  const itemsBefore = (
    await db.query("select id from public.stay_items where reservation_id=$1 order by id", [id])
  ).rows;
  const moneyBefore = (await db.query("select * from public.financial_entries")).rows;
  assert.equal(
    (await db.query("select to_regclass('public.reservation_requests') name")).rows[0].name,
    null,
  );
  cli("migration", "up", "--local");
  const detail = ok(await who.service.getReservation(id));
  assert.deepEqual(detail.items.map((i) => i.id).sort(), itemsBefore.map((i) => i.id).sort());
  assert.equal(detail.items.length, 2);
  assert.equal(
    detail.items.find((i) => i.roomTypeId === TYPES.standard).assignments[0].roomId,
    null,
  );
  assert.equal(
    detail.items.find((i) => i.roomTypeId === TYPES.family).assignedRoom.id,
    ROOMS.family1,
  );
  const replay = await who.client.rpc("create_reservation", legacyRequest);
  assert.equal(replay.error, null);
  assert.deepEqual(replay.data, { ...created.data, replayed: true });
  ok(
    await who.service.cancelReservation({
      reservationId: id,
      expectedRevision: 1,
      idempotencyKey: newKey("upgrade-cancel"),
      reason: "Prueba de actualización",
    }),
  );
  const replayAfter = await who.client.rpc("create_reservation", legacyRequest);
  assert.equal(replayAfter.error, null);
  assert.equal(replayAfter.data.replayed, true);
  assert.deepEqual((await db.query("select * from public.financial_entries")).rows, moneyBefore);
  assert.equal(
    (await db.query("select source_reference from public.reservations where id=$1", [id])).rows[0]
      .source_reference,
    "synthetic-P01-original",
  );
  assert.equal(
    (await db.query("select sum(committed)::int n from public.inventory_nights")).rows[0].n,
    0,
  );
  console.log(
    "PASS: populated P01 -> P02 upgrade, current segments, legacy replay after revision change, source IDs and financial history preserved.",
  );
} finally {
  await db.end();
}
