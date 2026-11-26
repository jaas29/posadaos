// Real local database plus the FAKE Cloudbeds server. Nothing here contacts Cloudbeds, so it
// proves our handling of the documented shapes, not the real API's behaviour. Fictional data.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, localToday } from "@/contracts/dates";
import { createReportingService } from "@/modules/reporting";
import { createCloudbedsService, mirrorToEntries } from "@/modules/cloudbeds";
import {
  FAKE_API_KEY,
  fakeReservation,
  startFakeCloudbeds,
  type FakeCloudbeds,
} from "../fixtures/cloudbeds-fake";
import { adminDb, signedIn, USERS, VOLCAN } from "./helpers";

const today = localToday("America/Costa_Rica");
const noWait = async () => undefined;
let fake: FakeCloudbeds;
const db = adminDb();

const env = () => ({
  POSADA_CLOUDBEDS_MODE: "fake",
  POSADA_CLOUDBEDS_API_KEY: FAKE_API_KEY,
  POSADA_CLOUDBEDS_BASE_URL: fake.url,
  POSADA_CLOUDBEDS_SOURCE_CURRENCY: "USD",
});
async function service(email: string = USERS.owner) {
  const session = await signedIn(email);
  return { ...session, cloudbeds: createCloudbedsService(session.client, session.actor, env()) };
}
const counts = async () => {
  const { rows } = await db.query(
    `select (select count(*) from public.cloudbeds_reservations where property_id = $1)::int as mirror,
            (select count(*) from public.reservations where property_id = $1)::int as reservations`,
    [VOLCAN],
  );
  return rows[0] as { mirror: number; reservations: number };
};

beforeAll(async () => {
  fake = await startFakeCloudbeds();
});
afterAll(async () => {
  await db.query("delete from public.inventory_sources where property_id = $1", [VOLCAN]);
  await fake.close();
  await db.end();
});
beforeEach(async () => {
  await db.query("delete from public.cloudbeds_sync_leases where property_id = $1", [VOLCAN]);
  await db.query("delete from public.inventory_sources where property_id = $1", [VOLCAN]);
  const session = await signedIn(USERS.owner);
  const mode = await session.client.rpc("set_inventory_source", {
    p_property_id: VOLCAN,
    p_mode: "cloudbeds",
    p_expected_revision: 0,
    p_reason: "Fictional test reconciliation",
    p_reconciled: true,
  });
  expect(mode.error).toBeNull();
  await db.query("delete from public.cloudbeds_reservations where property_id = $1", [VOLCAN]);
  await db.query("delete from public.cloudbeds_sync_runs where property_id = $1", [VOLCAN]);
  fake.reservations.length = 0;
  fake.requests.length = 0;
  fake.failWith = null;
});

describe("Cloudbeds sync", () => {
  it("copies reservations without touching PosadaOS reservations", async () => {
    fake.reservations.push(
      fakeReservation({
        reservationID: "S1",
        guestName: "Ana Ficticia",
        startDate: today,
        endDate: addDays(today, 2),
        roomName: "101",
        balance: 45,
      }),
    );
    const before = await counts();
    const { cloudbeds } = await service();
    expect(await cloudbeds.sync({ sleep: noWait })).toEqual({
      status: "ok",
      data: { reservations: 1, requests: 1 },
    });
    const after = await counts();
    expect(after.mirror).toBe(1);
    expect(after.reservations).toBe(before.reservations);
    const read = await cloudbeds.listMirror(today, today);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") throw new Error(read.message);
    const rows = read.data;
    expect(rows[0]).toMatchObject({
      guest_name: "Ana Ficticia",
      balance_minor: "4500",
      balance_currency: "USD",
    });
  });

  it("labels companion reports/exports as local-only, excludes mirror money/nights, and refuses an unknown source", async () => {
    const session = await service();
    const reporting = createReportingService(session.client, session.actor);
    const query = { from: today, to: addDays(today, 2), on: today };
    const before = await reporting.getMetricReport(query);
    if (before.status !== "ok") throw Error(JSON.stringify(before));
    fake.reservations.push(
      fakeReservation({
        reservationID: "CB-REPORT-ONLY",
        startDate: today,
        endDate: addDays(today, 2),
        balance: "999.99",
      }),
    );
    expect((await session.cloudbeds.sync({ sleep: noWait })).status).toBe("ok");
    const after = await reporting.getMetricReport(query);
    expect(after.status).toBe("ok");
    if (after.status !== "ok") throw Error(JSON.stringify(after));
    expect(after.data.inventorySource).toBe("cloudbeds");
    expect(after.data.occupancy).toEqual(before.data.occupancy);
    expect(after.data.cash).toEqual(before.data.cash);
    expect(after.data.balances).toEqual(before.data.balances);
    for (const kind of ["metricas", "reservas", "saldos"] as const) {
      const exported = await reporting.exportReport(kind, query);
      if (exported.status !== "ok") throw Error(JSON.stringify(exported));
      expect(exported.data.body).toContain("cobertura,fuente_inventario");
      expect(exported.data.filename).toContain("-local-cloudbeds-");
      if (kind === "metricas")
        expect(exported.data.body).toContain("registros_locales_sin_espejo_cloudbeds,cloudbeds");
    }
    const failedClient = new Proxy(session.client, {
      get(target, prop, receiver) {
        if (prop !== "rpc") return Reflect.get(target, prop, receiver);
        return (name: string, args: unknown) =>
          name === "read_inventory_source"
            ? Promise.resolve({ data: null, error: { code: "XX000" } })
            : Reflect.apply(target.rpc, target, [name, args]);
      },
    });
    expect(
      await createReportingService(failedClient, session.actor).getMetricReport(query),
    ).toMatchObject({ status: "retryable_failure", code: "cloudbeds_read_failed" });
  });

  it("first asks for current stays, then only for what changed", async () => {
    const { cloudbeds } = await service();
    await cloudbeds.sync({ sleep: noWait });
    await cloudbeds.sync({ sleep: noWait });
    expect(fake.requests[0]?.get("checkOutFrom")).toBe(addDays(today, -1));
    expect(fake.requests[0]?.get("modifiedFrom")).toBeNull();
    expect(fake.requests[1]?.get("modifiedFrom")).not.toBeNull();
  });

  it("applies a later change, and a cancellation removes the stay from the day", async () => {
    const booking = fakeReservation({
      reservationID: "S2",
      startDate: today,
      endDate: addDays(today, 2),
      roomName: "101",
    });
    fake.reservations.push(booking);
    const { cloudbeds, service: reservations } = await service();
    await cloudbeds.sync({ sleep: noWait });
    booking.status = "canceled";
    booking.dateModified = new Date(Date.now() + 1000).toISOString();
    await cloudbeds.sync({ sleep: noWait });
    const read = await cloudbeds.listMirror(today, today);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") throw new Error(read.message);
    const rows = read.data;
    expect(rows[0]?.status).toBe("canceled");
    const view = await reservations.getCalendarDisplay({ from: today, to: addDays(today, 1) });
    expect(view.status).toBe("ok");
    if (view.status === "ok") expect(mirrorToEntries(rows, view.data.roomTypes)).toEqual([]);
  });

  it("never lets an older copy overwrite a newer one", async () => {
    const newer = new Date(Date.now() + 20_000).toISOString();
    const booking = fakeReservation({
      reservationID: "S3",
      guestName: "Nuevo",
      startDate: today,
      endDate: addDays(today, 1),
      dateModified: newer,
    });
    fake.reservations.push(booking);
    const { cloudbeds } = await service();
    await cloudbeds.sync({ sleep: noWait });
    await db.query(
      `update public.cloudbeds_sync_runs set cursor_at = cursor_at - interval '1 day' where property_id = $1`,
      [VOLCAN],
    );
    booking.guestName = "Viejo";
    booking.dateModified = new Date(Date.now() - 3_600_000).toISOString();
    await cloudbeds.sync({ sleep: noWait });
    const result = await cloudbeds.listMirror(today, today);
    expect(result.status === "ok" && result.data[0]?.guest_name).toBe("Nuevo");
  });

  it("a failed sync changes nothing, says why and does not move the cursor", async () => {
    const { cloudbeds } = await service();
    await cloudbeds.sync({ sleep: noWait });
    const first = fake.requests[0];
    expect(first).toBeDefined();
    fake.failWith = 429;
    const result = await cloudbeds.sync({ sleep: noWait });
    expect(result).toMatchObject({ status: "failed", code: "rate_limited" });
    const status = await cloudbeds.getSyncStatus();
    expect(status).toMatchObject({ status: "ok", data: { ok: false } });
    expect(status.status === "ok" && status.data?.errorMessage).toContain("bajar el ritmo");
    const { rows } = await db.query(
      `select count(*)::int as n from public.cloudbeds_sync_runs where property_id = $1 and cursor_at is not null`,
      [VOLCAN],
    );
    expect(rows[0].n).toBe(1);
  });

  it("reception can read the copy but cannot sync or write it", async () => {
    fake.reservations.push(
      fakeReservation({ reservationID: "S4", startDate: today, endDate: addDays(today, 1) }),
    );
    await (await service()).cloudbeds.sync({ sleep: noWait });
    fake.requests.length = 0;
    const reception = await service(USERS.reception);
    expect(await reception.cloudbeds.sync({ sleep: noWait })).toMatchObject({
      code: "permission_denied",
    });
    expect(fake.requests).toHaveLength(0);
    expect(await reception.cloudbeds.listMirror(today, today)).toMatchObject({
      status: "ok",
      data: [expect.anything()],
    });
    const direct = await reception.client.rpc("cloudbeds_apply_sync", {
      p_property_id: VOLCAN,
      p_cursor: new Date().toISOString(),
      p_token: crypto.randomUUID(),
      p_requests: 0,
      p_rows: [],
    });
    expect(direct.error).not.toBeNull();
    const write = await reception.client
      .from("cloudbeds_reservations")
      .delete()
      .eq("property_id", VOLCAN);
    expect(write.error ?? (await counts()).mirror === 1).toBeTruthy();
    expect((await counts()).mirror).toBe(1);
  });
});

describe("audit A public boundaries", () => {
  it("mirror-only occupancy makes manual/AI availability unavailable, while display has no sellable counts", async () => {
    const { cloudbeds, service: reservations, client } = await service();
    fake.reservations.push(
      fakeReservation({
        reservationID: "MIRROR-ONLY",
        startDate: today,
        endDate: addDays(today, 2),
        roomName: "101",
      }),
    );
    expect((await cloudbeds.sync({ sleep: noWait })).status).toBe("ok");
    expect(await reservations.getCalendar({ from: today, to: addDays(today, 1) })).toMatchObject({
      status: "provider_pending",
      code: "cloudbeds_authoritative",
    });
    const display = await reservations.getCalendarDisplay({ from: today, to: addDays(today, 1) });
    expect(display.status).toBe("ok");
    if (display.status === "ok")
      expect(display.data.roomTypes.every((t) => Object.keys(t.availability).length === 0)).toBe(
        true,
      );
    const result = await reservations.createReservation({
      idempotencyKey: crypto.randomUUID(),
      source: "direct",
      guest: { fullName: "Fictional blocked booking" },
      items: [
        {
          roomTypeId: "20000000-0000-4000-8000-000000000001",
          arrival: addDays(today, 400),
          departure: addDays(today, 401),
          adults: 1,
          children: 0,
        },
      ],
    });
    expect(result).toMatchObject({ status: "provider_pending", code: "cloudbeds_authoritative" });
    // Direct RPC bypass receives the same database rejection, with rollback of guest and folio.
    const direct = await client.rpc("create_reservation", {
      p_property_id: VOLCAN,
      p_idempotency_key: crypto.randomUUID(),
      p_source: "direct",
      p_notes: "",
      p_guest: { full_name: "Direct fictional" },
      p_items: [
        {
          room_type_id: "20000000-0000-4000-8000-000000000001",
          arrival: addDays(today, 402),
          departure: addDays(today, 403),
          adults: 1,
          children: 0,
        },
      ],
    });
    expect(direct.error?.details).toBe("cloudbeds_authoritative");
  });

  it("checks source on quotes but leaves rate plan configuration reads available", async () => {
    const { createDatabaseRateRepository, createRateService } = await import("@/modules/rates");
    const { actor, client } = await service();
    const repository = createDatabaseRateRepository(client, { propertyIsFixture: true });
    const configured = await repository.configurePlan(VOLCAN, actor.userId, {
      idempotencyKey: crypto.randomUUID(),
      reason: "Fictional companion config read",
      code: `C${Date.now()}`,
      name: "Fictional plan",
      currency: "USD",
      chargesStatus: "configured",
      stayLengthBasis: "arrival_night",
      charges: [],
    });
    expect(configured.status).toBe("ok");
    const plans = await repository.listPlans(VOLCAN);
    expect(plans.status).toBe("ok");
    if (plans.status !== "ok" || !plans.data[0]) throw new Error("Missing fictional rate plan");
    expect((await repository.getPlan(VOLCAN, plans.data[0].id)).status).toBe("ok");
    const rates = createRateService({
      repository,
      actor,
      roomTypes: [
        { id: "20000000-0000-4000-8000-000000000001", name: "Fictional standard", maxOccupancy: 2 },
      ],
    });
    expect(
      await rates.quote({
        ratePlanId: plans.data[0].id,
        roomTypeId: "20000000-0000-4000-8000-000000000001",
        arrival: today,
        departure: addDays(today, 1),
        adults: 1,
        children: 0,
      }),
    ).toMatchObject({ status: "provider_pending", code: "cloudbeds_authoritative" });
  });

  it("serializes simultaneous fetches before any network I/O and releases the lease", async () => {
    const { cloudbeds } = await service();
    let unblock!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((r) => {
      entered = r;
    });
    const gate = new Promise<void>((r) => {
      unblock = r;
    });
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls++;
      entered();
      await gate;
      return new Response(JSON.stringify({ success: true, data: [] }));
    };
    const first = cloudbeds.sync({ fetchImpl, sleep: noWait });
    await started;
    const second = await cloudbeds.sync({ fetchImpl, sleep: noWait });
    expect(second).toMatchObject({ status: "failed", code: "sync_unavailable" });
    expect(calls).toBe(1);
    unblock();
    expect((await first).status).toBe("ok");
    expect((await cloudbeds.sync({ sleep: noWait })).status).toBe("ok");
  });

  it("requires an owner, current revision and reconciliation; active leases fence mode changes", async () => {
    const { client } = await service();
    const change = (c: typeof client, revision = 1, reconciled = true) =>
      c.rpc("set_inventory_source", {
        p_property_id: VOLCAN,
        p_mode: "posadaos",
        p_expected_revision: revision,
        p_reason: "Fictional reconciliation",
        p_reconciled: reconciled,
      });
    expect((await change((await service(USERS.reception)).client)).error?.code).toBe("PT403");
    expect((await change(client, 0)).error?.code).toBe("PT409");
    expect((await change(client, 1, false)).error?.code).toBe("PT422");
    const token = crypto.randomUUID();
    expect(
      (await client.rpc("cloudbeds_claim_sync", { p_property_id: VOLCAN, p_token: token })).data,
    ).toBe(true);
    expect((await change(client)).error?.message).toBe("sync_in_progress");
    await client.rpc("cloudbeds_release_sync", { p_property_id: VOLCAN, p_token: token });
    expect((await change(client)).error).toBeNull();
    const { rows } = await db.query(
      "select details from public.audit_events where property_id=$1 and action='inventory.source_changed' order by id desc limit 1",
      [VOLCAN],
    );
    expect(rows[0].details).toMatchObject({
      mode: "posadaos",
      previous: "cloudbeds",
      reconciled: true,
    });
    const local = await (
      await service()
    ).service.getCalendar({ from: today, to: addDays(today, 1) });
    expect(local.status).toBe("ok");
    const other = await signedIn(USERS.otherReception);
    expect((await other.service.getCalendar({ from: today, to: addDays(today, 1) })).status).toBe(
      "ok",
    );
  });

  it("binds live credentials to the intended property even for an actor with owner permissions", async () => {
    const { client, actor } = await service();
    const cloudbeds = createCloudbedsService(
      client,
      { ...actor, property: { ...actor.property, id: "10000000-0000-4000-8000-000000000002" } },
      {
        POSADA_ENV_MODE: "staging",
        POSADA_CLOUDBEDS_MODE: "live",
        POSADA_CLOUDBEDS_API_KEY: "fictional-never-sent",
        POSADA_CLOUDBEDS_PROPERTY_ID: VOLCAN,
        POSADA_CLOUDBEDS_MODIFIED_TIMEZONE: "UTC",
      },
    );
    let calls = 0;
    expect(
      await cloudbeds.sync({
        fetchImpl: async () => {
          calls++;
          throw new Error("Forbidden");
        },
      }),
    ).toMatchObject({ status: "failed", code: "property_binding_mismatch" });
    expect(calls).toBe(0);
  });

  it("updates multi-room reservations atomically, removes old rooms and preserves exact unknown/verified source money", async () => {
    const booking = fakeReservation({
      reservationID: "MULTI",
      startDate: today,
      endDate: addDays(today, 3),
      balance: "90071992547409.91",
      currency: "USD",
      roomName: "101",
    });
    booking.rooms.push({
      ...booking.rooms[0]!,
      subReservationID: "room2",
      roomName: "UNKNOWN",
      roomCheckOut: addDays(today, 4),
    });
    fake.reservations.push(booking);
    const { cloudbeds } = await service();
    expect((await cloudbeds.sync({ sleep: noWait })).status).toBe("ok");
    let read = await cloudbeds.getMirrorReservation("MULTI");
    expect(read.status === "ok" && read.data).toMatchObject([
      { balance_minor: "9007199254740991", balance_currency: "USD" },
      { balance_minor: "9007199254740991", balance_currency: "USD" },
    ]);
    booking.rooms.shift();
    booking.dateModified = new Date(Date.now() + 1000).toISOString();
    booking.balance = null;
    expect((await cloudbeds.sync({ sleep: noWait })).status).toBe("ok");
    read = await cloudbeds.getMirrorReservation("MULTI");
    expect(read.status === "ok" && read.data).toMatchObject([
      { sub_reservation_id: "room2", balance_minor: null, balance_currency: null },
    ]);
    if (read.status === "ok") expect(read.data).toHaveLength(1);
  });

  it("rejects future/invalid cursor evidence before fetching and cannot save with an expired lease", async () => {
    const { cloudbeds, client } = await service();
    await cloudbeds.sync({ sleep: noWait });
    await db.query(
      "update public.cloudbeds_sync_runs set cursor_at=now()+interval '1 day' where property_id=$1",
      [VOLCAN],
    );
    fake.requests.length = 0;
    expect(await cloudbeds.sync({ sleep: noWait })).toMatchObject({
      status: "failed",
      code: "invalid_cursor",
    });
    expect(fake.requests).toHaveLength(0);
    const token = crypto.randomUUID();
    await client.rpc("cloudbeds_claim_sync", { p_property_id: VOLCAN, p_token: token });
    await db.query(
      "update public.cloudbeds_sync_leases set expires_at=now()-interval '1 second' where property_id=$1",
      [VOLCAN],
    );
    expect(
      (
        await client.rpc("cloudbeds_apply_sync", {
          p_property_id: VOLCAN,
          p_token: token,
          p_cursor: new Date().toISOString(),
          p_requests: 0,
          p_rows: [],
        })
      ).error?.message,
    ).toBe("sync_lease_lost");
  });
});

describe("audit A source transition concurrency", () => {
  it("holds the inventory lock through a mode change, so an overlapping manual submission rechecks the committed source", async () => {
    const { client, actor, service: reservations } = await service();
    expect(
      (
        await client.rpc("set_inventory_source", {
          p_property_id: VOLCAN,
          p_mode: "posadaos",
          p_expected_revision: 1,
          p_reason: "Fictional precondition",
          p_reconciled: true,
        })
      ).error,
    ).toBeNull();
    const connection = await db.connect();
    let submission: ReturnType<typeof reservations.createReservation> | undefined;
    try {
      await connection.query("begin");
      await connection.query("select set_config('request.jwt.claim.sub',$1,true)", [actor.userId]);
      await connection.query(
        "select public.set_inventory_source($1,'cloudbeds',2,'Fictional concurrent transition',true)",
        [VOLCAN],
      );
      // This public operation will block on the source transaction's inventory lock.
      submission = reservations.createReservation({
        idempotencyKey: crypto.randomUUID(),
        source: "phone",
        guest: { fullName: "Fictional concurrent guest" },
        items: [
          {
            roomTypeId: "20000000-0000-4000-8000-000000000001",
            arrival: addDays(today, 405),
            departure: addDays(today, 406),
            adults: 1,
            children: 0,
          },
        ],
      });
      await expect
        .poll(
          async () => {
            const waiting = await db.query(
              "select exists(select 1 from pg_stat_activity where wait_event_type='Lock' and wait_event='advisory' and query ilike '%create_reservation%') as blocked",
            );
            return waiting.rows[0].blocked;
          },
          { timeout: 3000, interval: 10 },
        )
        .toBe(true);
      await connection.query("commit");
      expect(await submission).toMatchObject({
        status: "provider_pending",
        code: "cloudbeds_authoritative",
      });
    } finally {
      await connection.query("rollback");
      connection.release();
      if (submission) await submission;
    }
  });
});
