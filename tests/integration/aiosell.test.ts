import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createChannelService,
  createPostgresChannelRepository,
  DEFAULT_RETRY_POLICY,
} from "@/modules/channels";
import { createAiosellAdapter } from "@/modules/channels/aiosell/adapter";
import { createAiosellClient } from "@/modules/channels/aiosell/client";
import { aiosellBasic, readAiosellConfig } from "@/modules/channels/aiosell/config";
import { receiveAiosellWebhook } from "@/modules/channels/aiosell/receive";
import { createAiosellSync } from "@/modules/channels/aiosell/sync";
import { createImportService } from "@/modules/migration";
import { switchStatus } from "@/modules/channels/switch-matching";
import { createChannelWorker } from "@/workers/channel-worker";
import { workerWiring } from "@/workers/wiring";
import { AIOSELL_TEST_ENV, aiosellCancel, aiosellFixture } from "../fixtures/aiosell";
import { standardRows, workbookFromRows } from "../fixtures/cloudbeds-xlsx";
import { startAiosellFake } from "./aiosell-fake";
import { LAGO, newKey, ROOMS, signedIn, TYPES, USERS, VOLCAN } from "./helpers";
import { changeRate, countWhere, night, otaPool, owner, RATE_PLAN, resetOta } from "./ota-support";

const config = readAiosellConfig(AIOSELL_TEST_ENV);
if (config.state !== "configured") throw new Error("Aiosell test config failed");
let db: pg.Pool;
let runtime: pg.Pool;
let fake: Awaited<ReturnType<typeof startAiosellFake>>;

async function clearAiosell() {
  await db.query(`delete from public.channel_revision_watermarks where scope_key like 'scope:v1:aiosell:%';
    delete from public.channel_job_events where job_id in (select id from public.channel_jobs where provider = 'aiosell');
    delete from public.channel_jobs where provider = 'aiosell';
    delete from public.channel_accounts where provider = 'aiosell';
    delete from public.ota_channel_settings where provider = 'aiosell';
    delete from public.ota_product_mappings where provider = 'aiosell';
    delete from public.ota_ari_state where provider = 'aiosell';
    truncate private.aiosell_sync_state`);
}

async function setupMapping() {
  const { client } = await owner();
  const result = await client.rpc("ota_mapping_set", {
    p_property_id: VOLCAN,
    p_provider: "aiosell",
    p_room_type_id: TYPES.standard,
    p_rate_plan_id: RATE_PLAN,
    p_external_room_id: "suite",
    p_external_rate_id: "suite-d-cp",
    p_reason: "Vincular productos ficticios",
  });
  expect(result.error).toBeNull();
}

function harness(fictionalReplay = false) {
  if (config.state !== "configured") throw new Error("Aiosell test config failed");
  const repository = createPostgresChannelRepository(runtime);
  const channels = createChannelService({ repository });
  const client = createAiosellClient(config, fake.fetch);
  const wiring = workerWiring({
    sql: runtime,
    email: { state: "unconfigured", reason: "not_set", message: "Sin correo" },
    aiosellAdapter: createAiosellAdapter(client, runtime),
  });
  const worker = createChannelWorker({
    workerId: "aiosell-test",
    repository,
    providers: wiring.providers,
    inboundHandlers: wiring.inboundHandlers,
    policy: { ...DEFAULT_RETRY_POLICY, baseDelayMs: 20, maxDelayMs: 40 },
    random: () => 0,
    leaseMs: 8_000,
  });
  return {
    sync: createAiosellSync(runtime, channels, client, fictionalReplay),
    async drain() {
      for (let round = 0; round < 20; round++) {
        const result = await worker.runOnce();
        if (result.status !== "ok") throw new Error(`Aiosell worker unavailable: ${result.code}`);
        if (
          !(await countWhere(
            db,
            "public.channel_jobs where provider = 'aiosell' and state in ('pending', 'leased')",
          ))
        )
          return;
        if (result.claimed === 0) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("Aiosell worker did not drain");
    },
  };
}

function webhook(
  payload: unknown,
  auth = aiosellBasic(AIOSELL_TEST_ENV.POSADA_AIOSELL_WEBHOOK_SECRET),
) {
  return receiveAiosellWebhook(
    new Request("http://localhost/api/canales/aiosell", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: auth },
      body: JSON.stringify(payload),
    }),
    config,
    async () => runtime,
  );
}

async function reservation(code: string) {
  const { rows } = await db.query(
    `select r.status, r.source, s.arrival::text, s.departure::text, r.notes
      from public.reservations r join public.stay_items s on s.reservation_id = r.id and s.removed_at is null
      where r.source_reference = $1`,
    [code],
  );
  return rows[0];
}

beforeAll(async () => {
  db = otaPool();
  const password = crypto.randomUUID();
  await db.query(`alter role posada_runtime login password '${password}'`);
  const url = new URL(process.env.POSADA_LOCAL_DB_URL!);
  url.username = "posada_runtime";
  url.password = password;
  runtime = new pg.Pool({ connectionString: url.href, max: 8 });
  fake = await startAiosellFake();
});

beforeEach(async () => {
  await clearAiosell();
  await resetOta(db);
  fake.calls.length = 0;
  fake.failures.length = 0;
  fake.setReservations([]);
  await db.query("update public.rate_plans set currency = 'INR' where id = $1", [RATE_PLAN]);
  const { client } = await owner();
  expect(
    (
      await client.rpc("aiosell_configure", {
        p_property_id: VOLCAN,
        p_enabled: true,
        p_reason: "Sandbox ficticio",
      })
    ).error,
  ).toBeNull();
  await setupMapping();
});

afterAll(async () => {
  await clearAiosell();
  await db.query("update public.rate_plans set currency = 'USD' where id = $1", [RATE_PLAN]);
  await Promise.all([fake.close(), runtime.end()]);
  await db.query("alter role posada_runtime nologin password null");
  await db.end();
});

describe("Aiosell sandbox · ARI, durable inbox and reconciliation", () => {
  it("publishes inventory net of an actual Cloudbeds file import and a room block, plus rates and restrictions", async () => {
    const { actor, client } = await owner();
    const imports = createImportService(client, actor);
    const [row] = standardRows(night(2), "AIOSELL-FICTICIO-");
    const staged = await imports.stage("aiosell-ficticio.xlsx", workbookFromRows([row!]));
    if (staged.status !== "ok") throw new Error(staged.message);
    const imported = await imports.apply(
      staged.data.token,
      { currency: null, categoryMap: {} },
      newKey("aiosell-import"),
    );
    expect(imported.status).toBe("ok");
    expect(await countWhere(db, "public.reservations where source = 'import'")).toBe(1);
    const block = await client.rpc("set_inventory_block", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("aiosell-block"),
      p_reason: "Bloqueo ficticio",
      p_blocked: true,
      p_room_id: ROOMS.std101,
      p_arrival: night(2),
      p_departure: night(3),
    });
    expect(block.error).toBeNull();
    await changeRate(night(0), night(7), "184725");
    const { sync, drain } = harness();
    expect(await sync.runOnce()).toBeNull();
    await drain();

    const inventory = fake.calls.find((call) => call.path === "/update/sample-pms");
    expect(inventory?.body.updates).toEqual(
      expect.arrayContaining([
        { startDate: night(2), endDate: night(2), rooms: [{ roomCode: "suite", available: 1 }] },
      ]),
    );
    expect(fake.calls).toContainEqual(
      expect.objectContaining({
        path: "/update-rates/sample-pms",
        body: expect.objectContaining({
          updates: [
            {
              startDate: night(0),
              endDate: night(6),
              rates: [{ roomCode: "suite", rateplanCode: "suite-d-cp", rate: 1847.25 }],
            },
          ],
        }),
      }),
    );
    expect(fake.calls).toContainEqual(
      expect.objectContaining({
        path: "/update-rates/sample-pms",
        body: expect.objectContaining({ toChannels: ["agoda"] }),
      }),
    );
    expect((await client.rpc("aiosell_status", { p_property_id: VOLCAN })).data).toEqual(
      expect.objectContaining({ lastPush: expect.any(String), mappingCount: 1 }),
    );

    fake.calls.length = 0;
    await sync.runOnce();
    await drain();
    expect(fake.calls).toHaveLength(0);
    await changeRate(night(1), night(2), "184726");
    await sync.runOnce();
    await drain();
    expect(fake.calls).toEqual([
      {
        path: "/update-rates/sample-pms",
        body: {
          hotelCode: "sandbox-pms",
          updates: [
            {
              startDate: night(1),
              endDate: night(1),
              rates: [{ roomCode: "suite", rateplanCode: "suite-d-cp", rate: 1847.26 }],
            },
          ],
        },
      },
    ]);
    fake.calls.length = 0;
    await db.query(
      "update private.aiosell_sync_state set last_full_at = now() - interval '25 hours'",
    );
    await sync.runOnce();
    await drain();
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls.find((call) => call.path === "/update/sample-pms")?.body.updates).toEqual(
      inventory?.body.updates,
    );
  });

  it("retries a transient rejection and records a false vendor acknowledgment without leaking its text", async () => {
    fake.failures.push(
      { status: 503, response: { success: false } },
      { status: 200, response: { success: false, message: "DO-NOT-STORE" } },
    );
    await changeRate(night(0), night(7), "125000");
    const { sync, drain } = harness();
    await sync.runOnce();
    await drain();
    const { rows } = await db.query(
      "select state, attempts, last_error_code, last_error_message from public.channel_jobs where direction = 'outbound' and provider = 'aiosell'",
    );
    expect(rows).toHaveLength(3);
    expect(rows).toContainEqual(expect.objectContaining({ state: "succeeded", attempts: 2 }));
    expect(rows).toContainEqual(
      expect.objectContaining({ state: "failed", last_error_code: "aiosell_update_rejected" }),
    );
    expect(JSON.stringify(rows)).not.toContain("DO-NOT-STORE");
  });

  it("verifies the callback, acknowledges a durable inbox receipt, and applies new/modify/cancel once", async () => {
    const id = "AS-FICTICIO-1";
    const created = aiosellFixture("book", id, night(3), night(5));
    expect((await webhook(created, "Basic invalid")).status).toBe(401);
    expect((await webhook({ ...created, hotelCode: "outside-sandbox" })).status).toBe(400);
    expect(await countWhere(db, "public.channel_jobs where provider = 'aiosell'")).toBe(0);
    const receipt = await webhook(created);
    expect(receipt.status).toBe(200);
    expect(await receipt.json()).toEqual({
      success: true,
      message: "Reservation Updated Successfully",
    });
    expect((await webhook(created)).status).toBe(200);
    expect(
      await countWhere(
        db,
        "public.channel_jobs where provider = 'aiosell' and direction = 'inbound'",
      ),
    ).toBe(1);
    expect(await reservation(id)).toBeUndefined();
    const { drain } = harness();
    await drain();
    expect(await reservation(id)).toMatchObject({
      status: "confirmed",
      source: "booking_com",
      arrival: night(3),
      notes: expect.stringContaining("ITINERARIO-FICTICIO"),
    });
    expect(
      JSON.stringify(
        await db.query("select normalized from public.channel_jobs where provider = 'aiosell'"),
      ),
    ).not.toMatch(/FICTIONAL-SENTINEL|fictional@example.test/);
    const edited = await webhook(aiosellFixture("modify", id, night(4), night(6)));
    expect(await edited.json()).toEqual({
      success: true,
      message: "Reservation Modified Successfully",
    });
    await drain();
    expect(await reservation(id)).toMatchObject({ arrival: night(4), departure: night(6) });
    const cancelled = await webhook(aiosellCancel(id));
    expect(await cancelled.json()).toEqual({
      success: true,
      message: "Reservation Cancelled Successfully",
    });
    await drain();
    expect(await reservation(id)).toMatchObject({ status: "cancelled" });
    expect(await countWhere(db, "public.financial_entries")).toBe(0);
  });

  it("handles out-of-order booking, ambiguity between modifications, and cancellation before creation", async () => {
    const { drain } = harness();
    const changedFirst = "AS-MODIFIED-FIRST";
    const cancelledFirst = "AS-CANCELLED-FIRST";
    await webhook(aiosellFixture("modify", changedFirst, night(5), night(6)));
    await webhook(aiosellCancel(cancelledFirst));
    await drain();
    await webhook(aiosellFixture("book", changedFirst, night(3), night(4)));
    await webhook(aiosellFixture("book", cancelledFirst, night(3), night(4)));
    await webhook(aiosellFixture("modify", changedFirst, night(4), night(5)));
    await drain();
    expect(await reservation(changedFirst)).toMatchObject({ arrival: night(5) });
    expect(await reservation(cancelledFirst)).toBeUndefined();
    const { client } = await owner();
    const { data } = await client.rpc("aiosell_open_conflicts", { p_property_id: VOLCAN });
    expect(data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bookingId: changedFirst,
          detailCode: "aiosell_revision_ambiguous",
        }),
        expect.objectContaining({ bookingId: cancelledFirst, kind: "unknown_cancellation" }),
      ]),
    );
    const conflict = (data as { id: string; bookingId: string }[]).find(
      (c) => c.bookingId === changedFirst,
    )!;
    expect(
      (
        await client.rpc("ota_conflict_resolve", {
          p_property_id: VOLCAN,
          p_conflict_id: conflict.id,
          p_action: "retry",
          p_reason: "Revisión de prueba",
        })
      ).error?.details,
    ).toBe("aiosell_revision_ambiguous");
  });

  it("pulls reservations into the same inbox, keeps overbooking/unmapped conflicts and enforces property permissions", async () => {
    const { sync, drain } = harness();
    const ids = ["AS-A", "AS-B", "AS-C", "AS-D"];
    const reservations = ids.map((id) => aiosellFixture("book", id, night(2), night(4)));
    const otherHotel = { ...reservations[0], bookingId: "AS-OTHER", hotelCode: "other" };
    const unknownRate = {
      ...reservations[0]!,
      bookingId: "AS-UNMAPPED",
      rooms: reservations[0]!.rooms.map((r) => ({ ...r, rateplanCode: "unknown" })),
    };
    fake.setReservations([...reservations, otherHotel, unknownRate]);
    expect(await sync.runOnce()).toBeNull();
    await drain();
    expect(await countWhere(db, "public.reservations where source = 'booking_com'")).toBe(3);
    expect(await reservation("AS-OTHER")).toBeUndefined();
    const reception = await signedIn(USERS.reception);
    const conflicts = await reception.client.rpc("aiosell_open_conflicts", {
      p_property_id: VOLCAN,
    });
    expect(conflicts.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "overbooking" }),
        expect.objectContaining({ kind: "unmapped_product", bookingId: "AS-UNMAPPED" }),
      ]),
    );
    expect(
      (await reception.client.rpc("aiosell_open_conflicts", { p_property_id: LAGO })).error?.code,
    ).toBe("PT403");
    expect(
      (
        await reception.client.rpc("aiosell_configure", {
          p_property_id: VOLCAN,
          p_enabled: false,
          p_reason: "Prueba de acceso",
        })
      ).error?.code,
    ).toBe("PT403");
    await sync.runOnce();
    expect(fake.calls.filter((call) => call.path === "/data/sample-pms")).toHaveLength(1);
    expect((await webhook(reservations[0])).status).toBe(200);
    expect(
      await countWhere(
        db,
        "public.channel_jobs where provider = 'aiosell' and direction = 'inbound'",
      ),
    ).toBe(5);
  });

  it("refuses outbound and inbound I/O when the account no longer belongs to a fixture", async () => {
    const { sync, drain } = harness();
    await changeRate(night(0), night(7), "125000");
    await db.query("select public.ota_ari_plan($1)", [VOLCAN]);
    await db.query("update public.properties set is_fixture = false where id = $1", [VOLCAN]);
    try {
      expect(
        (await webhook(aiosellFixture("book", "AS-NONFIXTURE", night(2), night(3)))).status,
      ).toBe(503);
      await sync.runOnce();
      await drain();
      expect(fake.calls).toHaveLength(0);
    } finally {
      await db.query("update public.properties set is_fixture = true where id = $1", [VOLCAN]);
    }
  });
});

describe("Aiosell switch-day inbox", () => {
  it("previews a received booking, links it once, and applies later events to the imported stay", async () => {
    const { actor, client } = await owner();
    const existing = standardRows(night(3), "CB-AIOSELL-SWITCH-")[0]!;
    const anonymous = standardRows(night(10), "CB-AIOSELL-REVIEW-")[0]!;
    const imports = createImportService(client, actor);
    const staged = await imports.stage(
      "cambio-aiosell-ficticio.xlsx",
      workbookFromRows([
        { ...existing, name: "Fictícia Invitáda", source: "Booking.com (Hotel Collect)" },
        { ...anonymous, name: "Otra Persona Inventada", source: "Booking.com (Hotel Collect)" },
      ]),
    );
    if (staged.status !== "ok") throw new Error(staged.message);
    expect(
      (
        await imports.apply(
          staged.data.token,
          { currency: null, categoryMap: {} },
          newKey("switch-import"),
        )
      ).status,
    ).toBe("ok");

    const scope = { p_property_id: VOLCAN, p_provider: "aiosell" };
    const change = (action: "start" | "end") =>
      client.rpc("channel_switch_change", {
        ...scope,
        p_action: action,
        p_reason: "Ensayo ficticio",
      });
    const booking = aiosellFixture("book", "OTA-AIOSELL-SWITCH", night(3), night(5));
    const { sync, drain } = harness(true);
    fake.setReservations([booking]);
    await sync.runOnce();
    try {
      const forecast = await client.rpc("channel_switch_status", { ...scope, p_preview: true });
      expect(forecast.error).toBeNull();
      expect(switchStatus.parse(forecast.data).preview).toMatchObject([
        {
          status: "linked",
          incoming: { code: booking.bookingId },
          candidates: [{ sourceReference: existing.id }],
        },
      ]);
      expect(await countWhere(db, "public.ota_reservation_links where provider = 'aiosell'")).toBe(
        0,
      );
      expect((await change("start")).error).toBeNull();
      expect((await change("end")).error?.message).toBe("switch_pending");
      await drain();

      const links = () =>
        db.query(
          `select l.external_version, l.ota_reservation_code, l.provider_booking_reference, r.id, r.source_reference, r.revision
          from public.ota_reservation_links l join public.reservations r on r.id = l.reservation_id
          where l.provider = 'aiosell'`,
        );
      const { rows } = await links();
      expect(rows).toEqual([
        expect.objectContaining({
          external_version: "1",
          ota_reservation_code: booking.bookingId,
          provider_booking_reference: booking.cmBookingId,
          source_reference: existing.id,
          revision: 1,
        }),
      ]);
      await db.query("update private.aiosell_sync_state set last_pull_attempt_at = null");
      await sync.runOnce();
      await drain();
      expect((await links()).rows).toEqual(rows);
      expect(await countWhere(db, "public.reservations")).toBe(2);
      expect(
        switchStatus.parse((await client.rpc("channel_switch_status", scope)).data).counts.linked,
      ).toBe(1);

      // The real sandbox intake path strips names. A booking with changed dates
      // and a compatible imported source must still reach owner review.
      const changed = aiosellFixture("book", "OTA-AIOSELL-UNNAMED", night(12), night(14));
      expect((await webhook(changed)).status).toBe(200);
      await drain();
      const status = async () =>
        switchStatus.parse((await client.rpc("channel_switch_status", scope)).data);
      expect((await status()).rows).toMatchObject([
        {
          status: "review",
          incoming: { code: changed.bookingId, name: null },
          candidates: [
            { sourceReference: anonymous.id, differences: expect.arrayContaining(["dates"]) },
          ],
        },
      ]);
      expect((await webhook(aiosellCancel(changed.bookingId))).status).toBe(200);
      await drain();
      const cancelled = (await status()).rows[0]!;
      expect(cancelled.incoming.status).toBe("cancelled");
      expect(
        (
          await client.rpc("channel_switch_change", {
            ...scope,
            p_action: "discard",
            p_reason: "Cancelación ficticia confirmada",
            p_booking_id: cancelled.id,
            p_token: cancelled.token,
          })
        ).data,
      ).toEqual({ outcome: "discarded" });
      expect((await change("end")).error).toBeNull();

      expect(
        (await webhook(aiosellFixture("modify", booking.bookingId, night(4), night(6)))).status,
      ).toBe(200);
      await drain();
      expect(await reservation(existing.id)).toMatchObject({
        status: "confirmed",
        arrival: night(4),
      });
      expect((await webhook(aiosellCancel(booking.bookingId))).status).toBe(200);
      await drain();
      expect(await reservation(existing.id)).toMatchObject({ status: "cancelled" });
      expect((await links()).rows[0]).toMatchObject({
        id: rows[0].id,
        external_version: "3",
        ota_reservation_code: booking.bookingId,
      });
      expect(await countWhere(db, "public.reservations")).toBe(2);
    } finally {
      await db.query("delete from private.channel_switch_bookings where provider = 'aiosell'");
      await db.query("delete from private.channel_switch_windows where provider = 'aiosell'");
    }
  });
});
