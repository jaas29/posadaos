// Unit tests against the labeled in-memory FIXTURE repository. They exercise the rates
// service interface; they are not database, RLS or A06 acceptance evidence.
import { describe, expect, it } from "vitest";
import type { Actor, Permission } from "@/contracts/access";
import type { LocalDate } from "@/contracts/dates";
import {
  FIXTURE_PENDING_PLAN_ID,
  FIXTURE_PLAN_ID,
  createFixtureRateRepository,
  createRateService,
  createUnavailableRateRepository,
  snapshotMatches,
  toPriceSnapshot,
  type RateChangeInput,
  type RateRepository,
} from "@/modules/rates";

const PROPERTY = "00000000-0000-4000-8000-00000000c001";
const OTHER_PROPERTY = "00000000-0000-4000-8000-00000000c002";
const TYPE = "00000000-0000-4000-8000-00000000d001";
const roomTypes = [{ id: TYPE, name: "Doble ficticia", maxOccupancy: 3 }];
const d = (value: string) => value as LocalDate;

function actor(permissions: Permission[], propertyId = PROPERTY): Actor {
  return {
    userId: "00000000-0000-4000-8000-00000000e001",
    email: null,
    displayName: "Persona ficticia",
    role: permissions.includes("rates.manage") ? "owner" : "reception",
    property: {
      id: propertyId,
      slug: "demo",
      name: "Propiedad ficticia",
      timezone: "America/Costa_Rica",
      defaultCurrency: "USD",
      isFixture: true,
    },
    permissions: new Set(permissions),
  };
}

const OWNER: Permission[] = [
  "reservations.view",
  "reservations.manage",
  "rates.manage",
  "reports.owner",
];
const RECEPTION: Permission[] = ["reservations.view", "reservations.manage"];

function setup(permissions = OWNER, repository?: RateRepository) {
  const repo =
    repository ??
    createFixtureRateRepository(
      { propertyId: PROPERTY, currency: "USD", roomTypes, from: d("2026-11-01"), nights: 60 },
      () => new Date("2026-11-02T15:00:00Z"),
    );
  return {
    repo,
    service: createRateService({ repository: repo, actor: actor(permissions), roomTypes }),
  };
}

const quoteInput = (
  arrival = "2026-11-10",
  departure = "2026-11-12",
  adults = 2,
  children = 0,
) => ({
  ratePlanId: FIXTURE_PLAN_ID,
  roomTypeId: TYPE,
  arrival,
  departure,
  adults,
  children,
});

function change(overrides: Partial<RateChangeInput> = {}): RateChangeInput {
  return {
    ratePlanId: FIXTURE_PLAN_ID,
    roomTypeId: TYPE,
    from: "2026-11-10",
    to: "2026-11-12",
    expectedRevision: 1,
    idempotencyKey: "rate-change-0001",
    reason: "Ajuste de temporada ficticio",
    patch: { amountMinor: "9000" },
    ...overrides,
  };
}

describe("rates service (fixture repository)", () => {
  it("quotes without holding inventory and marks fixture evidence", async () => {
    const { service } = setup();
    const result = await service.quote(quoteInput());
    expect(result.status).toBe("ok");
    if (result.status !== "ok" || result.data.outcome !== "quoted") throw new Error("not quoted");
    expect(result.data.holdsInventory).toBe(false);
    expect(result.data.isFixture).toBe(true);
    // 2 × 8000 + 10% fictional tax 2 × 800 + 1500 fictional per-stay fee
    expect(result.data.total.amountMinor).toBe("19100");
  });

  it("returns pending for a plan with unconfirmed taxes and outside configured dates", async () => {
    const { service } = setup();
    const pending = await service.quote({ ...quoteInput(), ratePlanId: FIXTURE_PENDING_PLAN_ID });
    expect(pending.status === "ok" && pending.data.outcome).toBe("pending_configuration");
    const gap = await service.quote(quoteInput("2026-12-30", "2027-01-02"));
    expect(gap.status === "ok" && gap.data.outcome).toBe("pending_configuration");
  });

  it("validates quote input in Spanish", async () => {
    const { service } = setup();
    const result = await service.quote(quoteInput("2026-11-12", "2026-11-12"));
    expect(result).toMatchObject({ status: "validation", field: "departure" });
    const zero = await service.quote(quoteInput("2026-11-10", "2026-11-12", 0));
    expect(zero).toMatchObject({ status: "validation", field: "adults" });
  });

  it("owner change is reflected in future quotes and audited with reason", async () => {
    const { service } = setup();
    const result = await service.changeRates(change());
    expect(result).toEqual({
      status: "ok",
      data: {
        ratePlanId: FIXTURE_PLAN_ID,
        revision: 2,
        changedNights: ["2026-11-10", "2026-11-11"],
        replayed: false,
      },
    });
    const quote = await service.quote(quoteInput());
    expect(
      quote.status === "ok" && quote.data.outcome === "quoted" && quote.data.roomTotal.amountMinor,
    ).toBe("18000");
    const history = await service.listChanges(FIXTURE_PLAN_ID);
    expect(history.status === "ok" && history.data[0]).toMatchObject({
      revision: 2,
      reason: "Ajuste de temporada ficticio",
      actorId: "00000000-0000-4000-8000-00000000e001",
      occurredAt: "2026-11-02T15:00:00.000Z",
    });
  });

  it("restrictions written by the owner block the matching quotes", async () => {
    const { service } = setup();
    await service.changeRates(
      change({ patch: { stopSell: true }, from: "2026-11-11", to: "2026-11-12" }),
    );
    const blocked = await service.quote(quoteInput("2026-11-10", "2026-11-13"));
    expect(
      blocked.status === "ok" &&
        blocked.data.outcome === "restricted" &&
        blocked.data.violations[0],
    ).toMatchObject({
      code: "stop_sell",
      date: "2026-11-11",
    });
  });

  it("rejects a stale revision and accepts after adopting the current one", async () => {
    const { service } = setup();
    expect((await service.changeRates(change())).status).toBe("ok");
    const stale = await service.changeRates(
      change({ idempotencyKey: "rate-change-0002", patch: { amountMinor: "7000" } }),
    );
    expect(stale).toMatchObject({
      status: "conflict",
      code: "stale_revision",
      details: { currentRevision: 2 },
    });
    const retry = await service.changeRates(
      change({
        idempotencyKey: "rate-change-0002",
        expectedRevision: 2,
        patch: { amountMinor: "7000" },
      }),
    );
    expect(retry.status === "ok" && retry.data.revision).toBe(3);
  });

  it("two simultaneous edits from the same revision: exactly one wins", async () => {
    const { service } = setup();
    const [a, b] = await Promise.all([
      service.changeRates(
        change({ idempotencyKey: "concurrent-a", patch: { amountMinor: "7000" } }),
      ),
      service.changeRates(
        change({ idempotencyKey: "concurrent-b", patch: { amountMinor: "6000" } }),
      ),
    ]);
    expect([a.status, b.status].sort()).toEqual(["conflict", "ok"]);
  });

  it("replays an identical submission and rejects a reused key with other content", async () => {
    const { service } = setup();
    await service.changeRates(change());
    const replay = await service.changeRates(change());
    expect(replay.status === "ok" && replay.data).toMatchObject({ revision: 2, replayed: true });
    const reused = await service.changeRates(change({ patch: { amountMinor: "1" } }));
    expect(reused).toMatchObject({ status: "conflict", code: "idempotency_key_reused" });
  });

  it("validates reason, min/max stay consistency, occupancy and weekdays", async () => {
    const { service } = setup();
    expect(await service.changeRates(change({ reason: " " }))).toMatchObject({
      status: "validation",
      field: "reason",
    });
    expect(await service.changeRates(change({ patch: { minStay: 5, maxStay: 2 } }))).toMatchObject({
      status: "validation",
      code: "min_above_max_stay",
    });
    expect(await service.changeRates(change({ patch: { maxOccupancy: 4 } }))).toMatchObject({
      status: "validation",
      code: "occupancy_above_room_type",
    });
    expect(await service.changeRates(change({ patch: {} }))).toMatchObject({
      status: "validation",
    });
    expect(await service.changeRates(change({ patch: { amountMinor: "10.50" } }))).toMatchObject({
      status: "validation",
    });
    // 2026-11-10 is Tuesday (2); only Saturdays (6) in a two-night range → nothing selected.
    expect(await service.changeRates(change({ weekdays: [6] }))).toMatchObject({
      code: "no_nights_selected",
    });
    const weekend = await service.changeRates(
      change({ from: "2026-11-09", to: "2026-11-16", weekdays: [5, 6] }),
    );
    expect(weekend.status === "ok" && weekend.data.changedNights).toEqual([
      "2026-11-13",
      "2026-11-14",
    ]);
  });

  it("denies rate changes without rates.manage and never changes data", async () => {
    const { service, repo } = setup(RECEPTION);
    expect(await service.changeRates(change())).toMatchObject({
      status: "denied",
      code: "permission_denied",
    });
    const plan = await repo.getPlan(PROPERTY, FIXTURE_PLAN_ID);
    expect(plan.status === "ok" && plan.data.revision).toBe(1);
    expect((await service.quote(quoteInput())).status).toBe("ok");
  });

  it("does not expose another property's plans", async () => {
    const { repo } = setup();
    const other = createRateService({
      repository: repo,
      actor: actor(OWNER, OTHER_PROPERTY),
      roomTypes,
    });
    expect(await other.listPlans()).toEqual({ status: "ok", data: [] });
    expect(await other.quote(quoteInput())).toMatchObject({ status: "not_found" });
    expect(await other.changeRates(change())).toMatchObject({ status: "not_found" });
  });

  it("accepted price snapshot stays unchanged after a later rate edit", async () => {
    const { service } = setup();
    const first = await service.quote(quoteInput());
    if (first.status !== "ok" || first.data.outcome !== "quoted") throw new Error("not quoted");
    const snapshot = toPriceSnapshot(first.data);
    const before = JSON.stringify(snapshot);
    expect(Object.isFrozen(snapshot.nightly[0])).toBe(true);

    await service.changeRates(change({ patch: { amountMinor: "12000" } }));
    const fresh = await service.quote(quoteInput());
    if (fresh.status !== "ok" || fresh.data.outcome !== "quoted") throw new Error("not quoted");

    expect(JSON.stringify(snapshot)).toBe(before);
    expect(snapshot.total.amountMinor).toBe("19100");
    expect(fresh.data.total.amountMinor).not.toBe("19100");
    expect(snapshotMatches(snapshot, fresh.data)).toBe(false);
    expect(snapshotMatches(snapshot, first.data)).toBe(true);
  });

  it("groups multi-item totals by currency only when every item is quoted", async () => {
    const { service } = setup();
    const both = await service.quoteMany([quoteInput(), quoteInput("2026-11-20", "2026-11-21")]);
    expect(both.status === "ok" && both.data.totals).toEqual([
      { amountMinor: "29400", currency: "USD" },
    ]);
    const mixed = await service.quoteMany([
      quoteInput(),
      { ...quoteInput(), ratePlanId: FIXTURE_PENDING_PLAN_ID },
    ]);
    expect(mixed.status === "ok" && mixed.data.totals).toBeNull();
    const bad = await service.quoteMany([quoteInput(), quoteInput("x", "y")]);
    expect(bad).toMatchObject({ status: "validation", itemIndex: 1 });
  });

  it("the unavailable store reports a pending schema, never an empty success", async () => {
    const { service } = setup(OWNER, createUnavailableRateRepository());
    expect(service.mode).toBe("unavailable");
    expect(await service.listPlans()).toMatchObject({
      status: "provider_pending",
      code: "rates_schema_pending",
    });
    expect(await service.quote(quoteInput())).toMatchObject({ status: "provider_pending" });
    expect(await service.changeRates(change())).toMatchObject({ status: "provider_pending" });
  });
});
