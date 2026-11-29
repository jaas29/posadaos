// Nestiz connector (TEST MODE ONLY) against a local fake of the documented API and this slot's
// real database. Fictional data only; nothing contacts nestiz.fr or any OTA.
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_RETRY_POLICY,
  createChannelService,
  createPostgresChannelRepository,
} from "@/modules/channels";
import {
  createNestizAdapter,
  createNestizClient,
  createNestizSync,
  enqueueNestizBooking,
  readNestizConfig,
  receiveNestizWebhook,
  signNestizPayload,
} from "@/modules/channels/nestiz";
import { createChannelWorker } from "@/workers/channel-worker";
import { workerWiring } from "@/workers/wiring";
import { prepareNestizCutover } from "@/modules/channels/nestiz/cutover";
import { createImportService } from "@/modules/migration";
import { switchStatus } from "@/modules/channels/switch-matching";
import { standardRows, workbookFromRows } from "../fixtures/cloudbeds-xlsx";
import { LAGO, ROOMS, TYPES, USERS, VOLCAN, newKey, signedIn } from "./helpers";
import { startNestizFake, type NestizFake } from "./nestiz-fake";
import { RATE_PLAN, changeRate, countWhere, night, otaPool, owner, resetOta } from "./ota-support";

const ACCOUNT = "demo-volcan-nestiz";
const LISTING = "lst_std_fake";
const TEST_KEY = "nz_test_fake_key_for_local_tests";
const WINDOW = 21;

let pool: pg.Pool;
let fake: NestizFake;

async function resetNestiz() {
  await resetOta(pool);
  await pool.query(
    `truncate public.nestiz_direct_mirrors, public.nestiz_calendar_state, public.nestiz_sync_state`,
  );
  await pool.query(`delete from public.channel_job_events where job_id in
    (select id from public.channel_jobs where provider = 'nestiz')`);
  await pool.query(`delete from public.channel_jobs where provider = 'nestiz'`);
  await pool.query(
    `delete from public.channel_revision_watermarks where scope_key like 'scope:v1:nestiz:%'`,
  );
  await pool.query(`delete from public.ota_reservation_links where provider = 'nestiz'`);
  // Only Nestiz is exercised here: other OTA accounts would plan parked jobs.
  await pool.query(
    `update public.channel_accounts set enabled = false where property_id = $1
    and channel in ('booking', 'expedia')`,
    [VOLCAN],
  );
  await pool.query(
    `insert into public.channel_accounts (property_id, channel, provider, account_ref, enabled)
     values ($1, 'nestiz', 'nestiz', $2, true)
     on conflict (provider, account_ref) do update set enabled = true`,
    [VOLCAN, ACCOUNT],
  );
  await pool.query(
    `insert into public.ota_channel_settings (property_id, provider, access_state, ari_window_days)
     values ($1, 'nestiz', 'test_access', $2)
     on conflict (property_id, provider) do update set ari_window_days = excluded.ari_window_days`,
    [VOLCAN, WINDOW],
  );
  const { client } = await owner();
  const { error } = await client.rpc("ota_mapping_set", {
    p_property_id: VOLCAN,
    p_provider: "nestiz",
    p_room_type_id: TYPES.standard,
    p_rate_plan_id: RATE_PLAN,
    p_external_room_id: LISTING,
    p_external_rate_id: "standard",
    p_reason: "Mapeo ficticio Nestiz",
  });
  if (error) throw new Error(`ota_mapping_set: ${error.message}`);
  await changeRate(night(0), night(WINDOW), "10000");
}

function harness() {
  const client = createNestizClient({ baseUrl: fake.url, apiKey: TEST_KEY, sleep: async () => {} });
  const repo = createPostgresChannelRepository(pool);
  const wiring = workerWiring({
    email: { state: "unconfigured", reason: "not_set", message: "sin correo" },
    sql: pool,
    nestizAdapter: createNestizAdapter({ client, sql: pool }),
  });
  const worker = createChannelWorker({
    workerId: "nestiz-test",
    repository: repo,
    providers: wiring.providers,
    inboundHandlers: wiring.inboundHandlers,
    policy: { ...DEFAULT_RETRY_POLICY, baseDelayMs: 30, maxDelayMs: 60 },
    leaseMs: 8_000,
    random: () => 0,
  });
  const channels = createChannelService({ repository: repo });
  const sync = createNestizSync({ sql: pool, channels, client, accountRef: ACCOUNT });
  return {
    client,
    channels,
    sync: () => sync.runOnce(),
    async drain(rounds = 40) {
      for (let i = 0; i < rounds; i += 1) {
        const s = await worker.runOnce();
        if (s.status !== "ok") throw new Error(`worker: ${s.code}`);
        if (s.claimed === 0) {
          const pending = await countWhere(
            pool,
            `public.channel_jobs where provider = 'nestiz' and state in ('pending', 'running')`,
          );
          if (pending === 0) return;
          await new Promise((r) => setTimeout(r, 50));
        }
      }
    },
    async cycle() {
      await this.sync();
      await this.drain();
    },
  };
}

async function reservationOf(externalId: string) {
  const { rows } = await pool.query(
    `select r.id, r.code, r.status, r.source, l.external_version,
       (select count(*)::int from public.stay_items s where s.reservation_id = r.id and s.removed_at is null) items,
       (select to_char(min(s.arrival), 'YYYY-MM-DD') from public.stay_items s where s.reservation_id = r.id and s.removed_at is null) arrival
     from public.ota_reservation_links l join public.reservations r on r.id = l.reservation_id
     where l.provider = 'nestiz' and l.external_reservation_id = $1`,
    [externalId],
  );
  return rows[0] as
    | {
        id: string;
        code: string;
        status: string;
        source: string;
        external_version: string;
        items: number;
        arrival: string;
      }
    | undefined;
}

beforeAll(async () => {
  pool = otaPool();
  fake = await startNestizFake();
  fake.addListing(LISTING, 3);
});
afterAll(async () => {
  await pool.query(`update public.channel_accounts set enabled = false where provider = 'nestiz'`);
  await pool.query(
    `update public.channel_accounts set enabled = true where property_id = $1
    and channel in ('booking', 'expedia')`,
    [VOLCAN],
  );
  await fake.close();
  await pool.end();
});
beforeEach(async () => {
  await resetNestiz();
  fake.calendarCalls.length = 0;
  fake.requests.length = 0;
  fake.bookings.clear();
});

describe("Nestiz test-mode guard", () => {
  it("refuses live mode and non-test keys, and accepts only nestiz.fr or loopback", () => {
    const base = { POSADA_NESTIZ_ACCOUNT_REF: ACCOUNT };
    expect(
      readNestizConfig({ ...base, POSADA_NESTIZ_MODE: "live", POSADA_NESTIZ_API_KEY: TEST_KEY })
        .state,
    ).toBe("unconfigured");
    expect(
      readNestizConfig({
        ...base,
        POSADA_NESTIZ_MODE: "test",
        POSADA_NESTIZ_API_KEY: "nz_live_abcdefghijk",
      }),
    ).toMatchObject({
      state: "unconfigured",
      reason: "key_not_test",
    });
    expect(
      readNestizConfig({
        ...base,
        POSADA_NESTIZ_MODE: "test",
        POSADA_NESTIZ_API_KEY: TEST_KEY,
        POSADA_NESTIZ_BASE_URL: "https://evil.example/api",
      }),
    ).toMatchObject({ state: "unconfigured", reason: "invalid" });
    expect(
      readNestizConfig({ ...base, POSADA_NESTIZ_MODE: "test", POSADA_NESTIZ_API_KEY: TEST_KEY }),
    ).toMatchObject({
      state: "configured",
      baseUrl: "https://nestiz.fr/api/v1",
    });
    expect(() =>
      createNestizClient({ baseUrl: fake.url, apiKey: "nz_live_abcdefghijk" }),
    ).toThrow();
  });
});

describe("Nestiz calendar (rates and restrictions)", () => {
  it("sends the full window once, then only the night that changed", async () => {
    const h = harness();
    await h.cycle();
    expect(fake.calendarCalls.length).toBeGreaterThanOrEqual(1);
    const rates = fake.calendarCalls.flatMap((c) => c.ranges).filter((r) => "rate" in r);
    expect(rates[0]).toMatchObject({ from: night(0), rate: 100 });
    // Nights 0..WINDOW-1 carry one rate: one range covers them.
    expect(rates).toHaveLength(1);
    fake.calendarCalls.length = 0;
    fake.requests.length = 0;

    await h.cycle();
    expect(fake.calendarCalls).toHaveLength(0); // nothing changed: nothing sent

    await changeRate(night(5), night(6), "12500");
    await h.cycle();
    const sent = fake.calendarCalls.flatMap((c) => c.ranges);
    expect(sent).toEqual([{ from: night(5), to: night(5), rate: 125 }]);
  });

  it("retries a 429 and a lost response without losing the update", async () => {
    const h = harness();
    fake.inject429(1);
    fake.injectDrop(1);
    await h.sync();
    await h.drain(80);
    const rates = fake.calendarCalls.flatMap((c) => c.ranges).filter((r) => "rate" in r);
    expect(rates.length).toBeGreaterThanOrEqual(1);
    expect(
      await countWhere(
        pool,
        `public.channel_jobs where provider = 'nestiz' and state in ('failed', 'exhausted')`,
      ),
    ).toBe(0);
  });
});

describe("Nestiz platform bookings (simulated Booking.com/Expedia)", () => {
  it("creates, modifies and cancels one stay; duplicates and old revisions change nothing", async () => {
    const h = harness();
    const b = fake.otaBooking({
      listingId: LISTING,
      platform: "booking",
      arrival: night(3),
      departure: night(5),
    });
    await h.cycle();
    const created = await reservationOf(b.id);
    expect(created).toMatchObject({
      status: "confirmed",
      source: "booking_com",
      items: 1,
      arrival: night(3),
    });

    fake.modifyOta(b.id, { arrival: night(4), departure: night(6) });
    await h.cycle();
    const moved = await reservationOf(b.id);
    expect(moved).toMatchObject({ id: created!.id, arrival: night(4), external_version: "2" });

    // Replays: the same revision again, and an older revision, leave the stay untouched.
    const rev2 = { ...fake.bookings.get(b.id)! };
    const old = { ...rev2, revision: 1, arrival: night(3), departure: night(5) };
    await enqueueNestizBooking(h.channels, {
      propertyId: VOLCAN,
      accountRef: ACCOUNT,
      booking: rev2,
      receivedAt: new Date(),
    });
    await enqueueNestizBooking(h.channels, {
      propertyId: VOLCAN,
      accountRef: ACCOUNT,
      booking: old,
      receivedAt: new Date(),
    });
    await h.drain();
    expect(await reservationOf(b.id)).toMatchObject({ arrival: night(4), external_version: "2" });
    expect(await countWhere(pool, `public.ota_reservation_links where provider = 'nestiz'`)).toBe(
      1,
    );

    fake.cancelOta(b.id);
    await h.cycle();
    expect(await reservationOf(b.id)).toMatchObject({ status: "cancelled" });
    // A cancellation never creates a refund or any ledger entry.
    expect(
      await countWhere(pool, `public.financial_entries where property_id = $1`, [VOLCAN]),
    ).toBe(0);
  });

  it("keeps an overbooked platform booking as an open conflict, never drops it", async () => {
    const h = harness();
    for (let i = 0; i < 4; i += 1) {
      fake.otaBooking({
        listingId: LISTING,
        platform: "expedia",
        arrival: night(7),
        departure: night(8),
      });
    }
    await h.cycle();
    expect(await countWhere(pool, `public.ota_reservation_links where provider = 'nestiz'`)).toBe(
      3,
    );
    expect(
      await countWhere(
        pool,
        `public.ota_reservation_conflicts where provider = 'nestiz' and status = 'open' and kind = 'overbooking'`,
      ),
    ).toBe(1);
  });

  it("ignores bookings of another Nestiz property in the same account", async () => {
    const h = harness();
    fake.addListing("lst_other_hotel", 2, "prop_other_hotel");
    fake.addListing("lst_same_hotel_unmapped", 1);
    const other = fake.otaBooking({
      listingId: "lst_other_hotel",
      arrival: night(11),
      departure: night(12),
    });
    const sameUnmapped = fake.otaBooking({
      listingId: "lst_same_hotel_unmapped",
      arrival: night(11),
      departure: night(12),
    });
    const mine = fake.otaBooking({ listingId: LISTING, arrival: night(11), departure: night(12) });
    await h.cycle();
    expect(await reservationOf(mine.id)).toMatchObject({ status: "confirmed" });
    expect(await reservationOf(other.id)).toBeUndefined();
    expect(
      await countWhere(
        pool,
        `public.ota_reservation_conflicts where provider = 'nestiz' and external_reservation_id = '${other.id}'`,
      ),
    ).toBe(0);
    // A room type of this same hotel that is not mapped is still surfaced for staff.
    expect(
      await countWhere(
        pool,
        `public.ota_reservation_conflicts where provider = 'nestiz' and status = 'open'
         and kind = 'unmapped_product' and external_reservation_id = '${sameUnmapped.id}'`,
      ),
    ).toBe(1);
  });

  it("splits a multi-room booking into one stay item per room", async () => {
    const h = harness();
    const b = fake.otaBooking({
      listingId: LISTING,
      arrival: night(9),
      departure: night(10),
      rooms: 2,
      adults: 3,
    });
    await h.cycle();
    expect(await reservationOf(b.id)).toMatchObject({ items: 2 });
  });
});

describe("Nestiz mirrors of PosadaOS-owned stays", () => {
  it("mirrors a direct booking and a block as Nestiz direct bookings, and cancels them after", async () => {
    const h = harness();
    const { service } = await owner();
    const r = await service.createReservation({
      idempotencyKey: newKey("nz-direct"),
      source: "direct",
      guest: { fullName: "Huésped Directo Ficticio" },
      items: [
        {
          roomTypeId: TYPES.standard,
          arrival: night(2),
          departure: night(4),
          adults: 2,
          children: 0,
        },
      ],
    });
    if (r.status !== "ok") throw new Error(r.status);
    const block = await service.setInventoryBlock({
      blocked: true,
      roomId: ROOMS.std101,
      arrival: night(10),
      departure: night(12),
      idempotencyKey: newKey("nz-block"),
      reason: "Mantenimiento ficticio",
    });
    if (block.status !== "ok") throw new Error(block.status);
    await h.cycle();
    const direct = [...fake.bookings.values()].filter(
      (b) => b.platform === "direct" && b.status === "confirmed",
    );
    expect(direct).toHaveLength(2);
    // Data minimization: the mirror carries the reservation code, never the guest's name.
    expect(direct.map((b) => b.guest.name).join(" ")).not.toContain("Ficticio");
    // PosadaOS's own mirrors are never imported back as channel reservations.
    expect(await countWhere(pool, `public.ota_reservation_links where provider = 'nestiz'`)).toBe(
      0,
    );

    const detail = await service.getReservation(r.data.reservationId);
    if (detail.status !== "ok") throw new Error(detail.status);
    const cancelled = await service.cancelReservation({
      reservationId: r.data.reservationId,
      expectedRevision: detail.data.revision,
      idempotencyKey: newKey("nz-cancel"),
      reason: "Cancelación ficticia",
    });
    expect(cancelled.status).toBe("ok");
    await h.cycle();
    const remaining = [...fake.bookings.values()].filter(
      (b) => b.platform === "direct" && b.status === "confirmed",
    );
    expect(remaining).toHaveLength(1); // the block stays mirrored
  });
});

describe("Nestiz webhook", () => {
  it("accepts a signed event once, refuses bad or old signatures", async () => {
    const h = harness();
    const secret = "whsec_fake_secret_for_tests_only";
    const config = {
      ...readNestizConfig({
        POSADA_NESTIZ_MODE: "test",
        POSADA_NESTIZ_API_KEY: TEST_KEY,
        POSADA_NESTIZ_ACCOUNT_REF: ACCOUNT,
        POSADA_NESTIZ_BASE_URL: fake.url,
        POSADA_NESTIZ_WEBHOOK_SECRET: secret,
      }),
    };
    const b = fake.otaBooking({ listingId: LISTING, arrival: night(14), departure: night(15) });
    const raw = JSON.stringify({
      id: "evt_1",
      object: "event",
      type: "booking.created",
      mode: "test",
      data: b,
    });
    const now = new Date();
    const t = Math.floor(now.getTime() / 1000);
    const send = (signature: string | null) =>
      receiveNestizWebhook({ config, pool, rawBody: raw, signature, now });

    expect((await send(signNestizPayload("wrong_secret_value_xx", t, raw))).status).toBe(401);
    expect((await send(signNestizPayload(secret, t - 600, raw))).status).toBe(401);
    expect((await send(null)).status).toBe(401);
    expect((await send(signNestizPayload(secret, t, raw))).status).toBe(200);
    expect((await send(signNestizPayload(secret, t, raw))).status).toBe(200); // replay
    await h.drain();
    expect(await countWhere(pool, `public.ota_reservation_links where provider = 'nestiz'`)).toBe(
      1,
    );
  });
});

describe("Nestiz reception conflicts", () => {
  it("exposes only property-scoped operational data and audits owner resolution with a reason", async () => {
    const h = harness();
    const ota = fake.otaBooking({
      listingId: LISTING,
      platform: "expedia",
      arrival: night(7),
      departure: night(8),
      rooms: 4,
      adults: 4,
      amount: 250.5,
    });
    await h.cycle();
    const ownerSession = await owner();
    const reception = await signedIn(USERS.reception);
    const visible = await reception.client.rpc("nestiz_open_conflicts", { p_property_id: VOLCAN });
    expect(visible.error).toBeNull();
    expect(visible.data).toEqual([
      expect.objectContaining({
        kind: "overbooking",
        origin: "expedia",
        code: ota.ota_reservation_code,
        totalMinor: "25050",
        currency: "USD",
        receivedAt: expect.any(String),
        rooms: expect.arrayContaining([
          expect.objectContaining({ arrival: night(7), departure: night(8), adults: 1 }),
        ]),
      }),
    ]);
    expect(JSON.stringify(visible.data)).not.toMatch(/Huésped Ficticio|example\.test|guest/);
    const foreign = await reception.client.rpc("nestiz_open_conflicts", { p_property_id: LAGO });
    expect(foreign.error?.code).toBe("PT403");
    const { id } = (visible.data as [{ id: string }])[0];
    const args = { p_property_id: VOLCAN, p_conflict_id: id, p_reason: "Reubicación ficticia" };
    expect((await reception.client.rpc("nestiz_resolve_conflict", args)).error?.code).toBe("PT403");
    expect(
      (await ownerSession.client.rpc("nestiz_resolve_conflict", { ...args, p_reason: " " })).error
        ?.details,
    ).toBe("reason_required");
    expect((await ownerSession.client.rpc("nestiz_resolve_conflict", args)).error).toBeNull();
    expect(
      (await reception.client.rpc("nestiz_open_conflicts", { p_property_id: VOLCAN })).data,
    ).toEqual([]);
    expect(await reservationOf(ota.id)).toBeUndefined();
    const audit = await pool.query(
      "select actor_id, details from public.audit_events where record_id = $1 and action = 'channel.conflict_dismiss'",
      [id],
    );
    expect(audit.rows).toEqual([
      {
        actor_id: ownerSession.actor.userId,
        details: expect.objectContaining({ reason: args.p_reason, provider: "nestiz" }),
      },
    ]);
  });
});

describe("Nestiz switch-day preparation in test mode", () => {
  it("previews without writes, links by source code, mirrors imported stays once and republishes ARI", async () => {
    const h = harness();
    const ota = fake.otaBooking({
      listingId: LISTING,
      platform: "booking",
      arrival: night(3),
      departure: night(5),
    });
    const { actor, client } = await owner();
    const imports = createImportService(client, actor);
    const [row] = standardRows(night(3), "CUTOVER-FAKE-");
    const [direct] = standardRows(night(8), newKey("nz-cloudbeds"));
    const staged = await imports.stage(
      "cambio-ficticio.xlsx",
      workbookFromRows([
        { ...row!, id: ota.ota_reservation_code!, source: "Booking.com" },
        direct!,
      ]),
    );
    if (staged.status !== "ok") throw new Error(staged.message);
    const appliedImport = await imports.apply(
      staged.data.token,
      { currency: null, categoryMap: {} },
      newKey("nz-import"),
    );
    expect(appliedImport.status).toBe("ok");
    expect(await countWhere(pool, "public.reservations where source = 'import'")).toBe(2);
    const input = { actor, client: h.client, sql: pool, accountRef: ACCOUNT, listings: [LISTING] };
    const reception = await signedIn(USERS.reception);
    await expect(prepareNestizCutover({ ...input, actor: reception.actor })).rejects.toThrow(
      "Solo el propietario",
    );
    const denied = await reception.client.rpc("nestiz_prepare_cutover", {
      p_property_id: VOLCAN,
      p_actor: actor.userId,
      p_account_ref: ACCOUNT,
      p_listings: [LISTING],
      p_remote: [],
    });
    expect(denied.error).not.toBeNull();

    const preview = await prepareNestizCutover(input);
    expect(preview).toMatchObject({
      counts: { vincular: 1, reflejar: 1 },
      applied: false,
      queued: 0,
    });
    expect(await countWhere(pool, "public.channel_jobs where provider = 'nestiz'")).toBe(0);
    expect(await countWhere(pool, "public.ota_reservation_links where provider = 'nestiz'")).toBe(
      0,
    );
    expect(fake.requests.every((r) => r.method === "GET")).toBe(true);

    fake.modifyOta(ota.id, { adults: 3 });
    const changed = await prepareNestizCutover({ ...input, expected: preview.token });
    expect(changed.changed).toBe(true);
    const result = await prepareNestizCutover({ ...input, expected: changed.token });
    expect(result).toMatchObject({ applied: true, queued: 1 });
    await h.cycle();
    expect(await reservationOf(ota.id)).toMatchObject({ source: "import", external_version: "2" });
    expect(await countWhere(pool, "public.reservations")).toBe(2);
    const mirrors = [...fake.bookings.values()].filter((b) => b.platform === "direct");
    expect(mirrors).toHaveLength(1);
    expect(mirrors[0]).toMatchObject({
      arrival: night(8),
      departure: night(10),
      guest: { name: /^R-\d+$/, email: null, phone: null },
    });
    expect(fake.calendarCalls.length).toBeGreaterThan(0);
    expect(
      await countWhere(pool, "public.audit_events where action = 'channel.nestiz_cutover'"),
    ).toBe(1);

    const second = await prepareNestizCutover(input);
    expect(second.counts).toEqual({ ya_reflejada: 1, ya_vinculada: 1 });
    expect(await prepareNestizCutover({ ...input, expected: second.token })).toMatchObject({
      applied: false,
      queued: 0,
    });
    await h.cycle();
    expect(fake.requests.filter((r) => r.method === "POST" && r.path === "/bookings")).toHaveLength(
      1,
    );
  });
});

describe("Nestiz provider-neutral switch window", () => {
  it("reviews similar names and changed stays, creates a clear new booking, and audits owner decisions", async () => {
    const h = harness();
    const { actor, client } = await owner();
    const reception = await signedIn(USERS.reception);
    const imports = createImportService(client, actor);
    const [twins] = standardRows(night(10), "CB-NZ-");
    const [changed] = standardRows(night(17), "CB-NZ-DIFFERENT-");
    const staged = await imports.stage(
      "cambio-nestiz-ficticio.xlsx",
      workbookFromRows([
        { ...twins!, name: "Amelia Ficticia Sol", source: "Booking.com (Hotel Collect)" },
        {
          ...twins!,
          id: "CB-NZ-SECOND",
          name: "Amalia Ficticia Sol",
          source: "Booking.com (Hotel Collect)",
        },
        {
          ...changed!,
          name: "María Ensayo Roca",
          category: "Cabina Familiar",
          source: "Expedia (Hotel Collect)",
        },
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

    const scope = { p_property_id: VOLCAN, p_provider: "nestiz" };
    const reason = "Comprobación ficticia por el propietario";
    const start = { ...scope, p_action: "start", p_reason: reason };
    const status = async () => {
      const result = await client.rpc("channel_switch_status", scope);
      expect(result.error).toBeNull();
      return switchStatus.parse(result.data);
    };
    expect((await reception.client.rpc("channel_switch_status", scope)).error?.code).toBe("PT403");
    expect((await reception.client.rpc("channel_switch_change", start)).error?.code).toBe("PT403");
    expect(
      (await reception.client.rpc("channel_switch_status", { ...scope, p_property_id: LAGO })).error
        ?.code,
    ).toBe("PT403");
    expect((await client.rpc("channel_switch_change", start)).error).toBeNull();

    try {
      const similar = fake.otaBooking({
        listingId: LISTING,
        arrival: night(10),
        departure: night(12),
        adults: 2,
        guestName: "Amelia Ficticia Sol",
      });
      const different = fake.otaBooking({
        listingId: LISTING,
        platform: "expedia",
        arrival: night(18),
        departure: night(20),
        adults: 2,
        guestName: "Roca Maria Ensayo",
      });
      const unique = fake.otaBooking({
        listingId: LISTING,
        arrival: night(13),
        departure: night(15),
        adults: 2,
        guestName: "Persona Nueva Inventada",
      });
      const distinct = fake.otaBooking({
        listingId: LISTING,
        arrival: night(11),
        departure: night(13),
        adults: 2,
        guestName: "Aurelia Ficticia Sol",
      });
      await h.cycle();
      expect((await status()).counts).toMatchObject({
        linked: 0,
        review: 3,
        created: 1,
        conflict: 0,
      });
      expect(await reservationOf(similar.id)).toBeUndefined();
      expect(await reservationOf(unique.id)).toMatchObject({
        source: "booking_com",
        status: "confirmed",
      });
      const similarRow = (await status()).rows.find(
        (row) => row.incoming.code === similar.ota_reservation_code,
      )!;
      expect(similarRow.candidates.map(({ sourceReference }) => sourceReference)).toEqual([
        twins!.id,
        "CB-NZ-SECOND",
      ]);
      expect(
        (await client.rpc("channel_switch_change", { ...start, p_action: "end" })).error?.message,
      ).toBe("switch_pending");

      const differentRow = (await status()).rows.find(
        (row) => row.incoming.code === different.ota_reservation_code,
      )!;
      const candidate = differentRow.candidates[0]!;
      expect(candidate.differences).toEqual(expect.arrayContaining(["dates", "rooms"]));
      expect(
        (
          await client.rpc("channel_switch_change", {
            ...scope,
            p_action: "link",
            p_reason: reason,
            p_booking_id: differentRow.id,
            p_token: differentRow.token,
            p_reservation_id: candidate.id,
          })
        ).data,
      ).toEqual({ outcome: "linked" });
      expect(await reservationOf(different.id)).toMatchObject({
        id: candidate.id,
        arrival: night(17),
        source: "import",
      });
      expect((await status()).rows.find((row) => row.id === differentRow.id)).toMatchObject({
        status: "linked",
        candidates: [{ differences: expect.arrayContaining(["dates", "rooms"]) }],
      });

      const distinctRow = (await status()).rows.find(
        (row) => row.incoming.code === distinct.ota_reservation_code,
      )!;
      expect(
        (
          await client.rpc("channel_switch_change", {
            ...scope,
            p_action: "create",
            p_reason: reason,
            p_booking_id: distinctRow.id,
            p_token: distinctRow.token,
          })
        ).data,
      ).toEqual({ outcome: "created" });
      expect(await reservationOf(distinct.id)).toMatchObject({ status: "confirmed" });

      fake.cancelOta(similar.id);
      await h.cycle();
      const updated = (await status()).rows.find((row) => row.id === similarRow.id)!;
      expect(updated.incoming.status).toBe("cancelled");
      const discard = { ...scope, p_action: "discard", p_reason: reason, p_booking_id: updated.id };
      expect(
        (await client.rpc("channel_switch_change", { ...discard, p_token: similarRow.token })).error
          ?.message,
      ).toBe("switch_review_changed");
      expect(
        (await client.rpc("channel_switch_change", { ...discard, p_token: updated.token })).data,
      ).toEqual({ outcome: "discarded" });
      expect(
        (await client.rpc("channel_switch_change", { ...start, p_action: "end" })).error,
      ).toBeNull();
      expect((await status()).counts).toEqual({
        linked: 1,
        created: 2,
        review: 0,
        conflict: 0,
        discarded: 1,
      });
      fake.modifyOta(different.id, { arrival: night(18), departure: night(21) });
      await h.cycle();
      expect(await reservationOf(different.id)).toMatchObject({
        id: candidate.id,
        arrival: night(18),
      });
      fake.cancelOta(different.id);
      await h.cycle();
      expect(await reservationOf(different.id)).toMatchObject({
        id: candidate.id,
        status: "cancelled",
      });
      expect(await countWhere(pool, "public.reservations")).toBe(5);
      const { rows } = await pool.query(
        "select action, actor_id, details from public.audit_events where action like 'channel.switch_%'",
      );
      for (const action of ["start", "link", "create", "discard", "end"]) {
        expect(rows).toContainEqual({
          action: "channel.switch_" + action,
          actor_id: actor.userId,
          details: expect.objectContaining({ reason }),
        });
      }
    } finally {
      await pool.query("delete from private.channel_switch_bookings where provider = 'nestiz'");
      await pool.query("delete from private.channel_switch_windows where provider = 'nestiz'");
    }
  });
});
