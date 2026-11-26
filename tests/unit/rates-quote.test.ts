// Unit tests (pure engine, fictional data). Not database or A06 acceptance evidence.
import { describe, expect, it } from "vitest";
import { addDays, eachNight, type LocalDate } from "@/contracts/dates";
import { addMoney, money, parseCurrency } from "@/contracts/money";
import {
  divRoundHalfUp,
  emptyNightRule,
  percentOf,
  quoteStay,
  totalsByCurrency,
  type ChargeComponent,
  type NightRule,
  type QuoteRequest,
  type RatePlan,
  type RoomTypeCapacity,
  type StayQuote,
} from "@/modules/rates";

const PLAN_ID = "00000000-0000-4000-8000-0000000000a1";
const TYPE_ID = "00000000-0000-4000-8000-0000000000b1";
const d = (value: string) => value as LocalDate;

const roomType: RoomTypeCapacity = { id: TYPE_ID, name: "Doble ficticia", maxOccupancy: 3 };

function plan(overrides: Partial<RatePlan> = {}): RatePlan {
  return {
    id: PLAN_ID,
    propertyId: "p",
    code: "T",
    name: "Plan de prueba",
    currency: parseCurrency("USD"),
    revision: 4,
    chargesStatus: "configured",
    charges: [],
    stayLengthBasis: "arrival_night",
    isFixture: true,
    ...overrides,
  };
}

function rules(from: string, to: string, overrides: Partial<NightRule> = {}): NightRule[] {
  return eachNight(d(from), d(to)).map((date) => ({
    ...emptyNightRule(date, TYPE_ID),
    amountMinor: "10000",
    includedOccupancy: 2,
    revision: 3,
    ...overrides,
  }));
}

function patchDay(list: NightRule[], date: string, overrides: Partial<NightRule>): NightRule[] {
  return list.map((rule) => (rule.date === date ? { ...rule, ...overrides } : rule));
}

function request(arrival: string, departure: string, adults = 2, children = 0): QuoteRequest {
  return {
    ratePlanId: PLAN_ID,
    roomTypeId: TYPE_ID,
    arrival: d(arrival),
    departure: d(departure),
    adults,
    children,
  };
}

function quoted(quote: StayQuote) {
  if (quote.outcome !== "quoted") throw new Error(`expected quoted, got ${quote.outcome}`);
  return quote;
}

const tax = (basisPoints: number, included = false, code = "tax"): ChargeComponent => ({
  code,
  label: `Impuesto ${code}`,
  kind: "tax",
  included,
  calculation: { type: "percent_of_room", basisPoints },
});

describe("rounding (bigint, half up)", () => {
  it("rounds ties away from zero and never uses floating point", () => {
    expect(divRoundHalfUp(5n, 10n)).toBe(1n);
    expect(divRoundHalfUp(4n, 10n)).toBe(0n);
    expect(divRoundHalfUp(15n, 10n)).toBe(2n);
    expect(percentOf(333n, 1050)).toBe(35n); // 34.965
    expect(percentOf(333n, 1000)).toBe(33n); // 33.3
    expect(percentOf(5n, 1000)).toBe(1n); // 0.5 tie
    expect(() => divRoundHalfUp(-1n, 10n)).toThrow();
  });
});

describe("local-night date boundaries [arrival, departure)", () => {
  it("prices only stay nights across a month boundary", () => {
    const q = quoted(
      quoteStay(
        plan(),
        roomType,
        request("2026-11-29", "2026-12-02"),
        rules("2026-11-29", "2026-12-03"),
      ),
    );
    expect(q.nightly.map((n) => n.date)).toEqual(["2026-11-29", "2026-11-30", "2026-12-01"]);
    expect(q.nights).toBe(3);
    expect(q.total).toEqual(money(30000n, "USD"));
    expect(q.holdsInventory).toBe(false);
  });

  it("crosses the year boundary", () => {
    const q = quoted(
      quoteStay(
        plan(),
        roomType,
        request("2026-12-31", "2027-01-02"),
        rules("2026-12-30", "2027-01-03"),
      ),
    );
    expect(q.nightly.map((n) => n.date)).toEqual(["2026-12-31", "2027-01-01"]);
  });

  it("ignores stop-sell and a missing price on the departure date (not a stay night)", () => {
    const list = patchDay(rules("2026-11-10", "2026-11-12"), "2026-11-12", {});
    const withDeparture = [
      ...list,
      { ...emptyNightRule(d("2026-11-12"), TYPE_ID), stopSell: true, revision: 3 },
    ];
    const q = quoted(
      quoteStay(plan(), roomType, request("2026-11-10", "2026-11-12"), withDeparture),
    );
    expect(q.nightly).toHaveLength(2);
  });
});

describe("missing configuration never yields a zero-price quote", () => {
  it("reports each missing night as pending configuration", () => {
    const list = rules("2026-11-10", "2026-11-14").filter((r) => r.date !== "2026-11-12");
    const q = quoteStay(plan(), roomType, request("2026-11-10", "2026-11-14"), list);
    expect(q.outcome).toBe("pending_configuration");
    if (q.outcome !== "pending_configuration") return;
    expect(q.missing).toEqual([
      expect.objectContaining({ code: "rate_missing", date: "2026-11-12" }),
    ]);
  });

  it("treats a restriction-only night (null price) as missing", () => {
    const list = patchDay(rules("2026-11-10", "2026-11-12"), "2026-11-11", { amountMinor: null });
    const q = quoteStay(plan(), roomType, request("2026-11-10", "2026-11-12"), list);
    expect(q.outcome).toBe("pending_configuration");
  });

  it("returns pending when tax/fee treatment is unconfirmed", () => {
    const q = quoteStay(
      plan({ chargesStatus: "pending" }),
      roomType,
      request("2026-11-10", "2026-11-12"),
      rules("2026-11-10", "2026-11-12"),
    );
    expect(q.outcome).toBe("pending_configuration");
    if (q.outcome !== "pending_configuration") return;
    expect(q.missing[0]?.code).toBe("charges_pending");
  });

  it("rejects an included per-stay fee and included amounts above the nightly rate", () => {
    const perStay: ChargeComponent = {
      code: "fee",
      label: "Cargo",
      kind: "fee",
      included: true,
      calculation: { type: "fixed_per_stay", amountMinor: "100" },
    };
    const a = quoteStay(
      plan({ charges: [perStay] }),
      roomType,
      request("2026-11-10", "2026-11-11"),
      rules("2026-11-10", "2026-11-11"),
    );
    expect(a.outcome === "pending_configuration" && a.missing[0]?.code).toBe("charge_invalid");

    const tooBig: ChargeComponent = {
      code: "fee",
      label: "Cargo",
      kind: "fee",
      included: true,
      calculation: { type: "fixed_per_night", amountMinor: "10001" },
    };
    const b = quoteStay(
      plan({ charges: [tooBig] }),
      roomType,
      request("2026-11-10", "2026-11-11"),
      rules("2026-11-10", "2026-11-11"),
    );
    expect(b.outcome === "pending_configuration" && b.missing[0]?.code).toBe(
      "included_exceeds_rate",
    );
  });
});

describe("restrictions explain which nightly rule blocks the stay", () => {
  const base = () => rules("2026-11-10", "2026-11-20");

  function violations(list: NightRule[], req: QuoteRequest, p = plan()) {
    const q = quoteStay(p, roomType, req, list);
    if (q.outcome !== "restricted") return [];
    return q.violations.map((v) => [v.code, v.date, v.limit ?? null]);
  }

  it("min stay on the arrival night", () => {
    const list = patchDay(base(), "2026-11-10", { minStay: 3 });
    expect(violations(list, request("2026-11-10", "2026-11-12"))).toEqual([
      ["min_stay", "2026-11-10", 3],
    ]);
    expect(quoteStay(plan(), roomType, request("2026-11-10", "2026-11-13"), list).outcome).toBe(
      "quoted",
    );
  });

  it("arrival-night basis ignores later nights; every-night basis enforces them", () => {
    const list = patchDay(base(), "2026-11-11", { minStay: 4 });
    const req = request("2026-11-10", "2026-11-12");
    expect(quoteStay(plan(), roomType, req, list).outcome).toBe("quoted");
    expect(violations(list, req, plan({ stayLengthBasis: "every_night" }))).toEqual([
      ["min_stay", "2026-11-11", 4],
    ]);
  });

  it("max stay", () => {
    const list = patchDay(base(), "2026-11-10", { maxStay: 2 });
    expect(violations(list, request("2026-11-10", "2026-11-13"))).toEqual([
      ["max_stay", "2026-11-10", 2],
    ]);
    expect(quoteStay(plan(), roomType, request("2026-11-10", "2026-11-12"), list).outcome).toBe(
      "quoted",
    );
  });

  it("stop-sell on any stay night", () => {
    const list = patchDay(base(), "2026-11-12", { stopSell: true });
    expect(violations(list, request("2026-11-10", "2026-11-14"))).toEqual([
      ["stop_sell", "2026-11-12", null],
    ]);
    expect(quoteStay(plan(), roomType, request("2026-11-10", "2026-11-12"), list).outcome).toBe(
      "quoted",
    );
    expect(quoteStay(plan(), roomType, request("2026-11-13", "2026-11-15"), list).outcome).toBe(
      "quoted",
    );
  });

  it("closed to arrival only blocks arriving on that date", () => {
    const list = patchDay(base(), "2026-11-12", { closedToArrival: true });
    expect(violations(list, request("2026-11-12", "2026-11-14"))).toEqual([
      ["closed_to_arrival", "2026-11-12", null],
    ]);
    expect(quoteStay(plan(), roomType, request("2026-11-11", "2026-11-14"), list).outcome).toBe(
      "quoted",
    );
  });

  it("closed to departure only blocks departing on that date", () => {
    const list = patchDay(base(), "2026-11-12", { closedToDeparture: true });
    expect(violations(list, request("2026-11-10", "2026-11-12"))).toEqual([
      ["closed_to_departure", "2026-11-12", null],
    ]);
    expect(quoteStay(plan(), roomType, request("2026-11-10", "2026-11-13"), list).outcome).toBe(
      "quoted",
    );
  });

  it("occupancy: room type capacity and a nightly rule limit", () => {
    expect(violations(base(), request("2026-11-10", "2026-11-12", 2, 2))).toEqual([
      ["occupancy_room_type", null, 3],
    ]);
    const list = patchDay(base(), "2026-11-11", { maxOccupancy: 2 });
    expect(violations(list, request("2026-11-10", "2026-11-12", 2, 1))).toEqual([
      ["occupancy_rule", "2026-11-11", 2],
    ]);
  });

  it("a blocking restriction takes precedence over missing prices", () => {
    const list = patchDay(base(), "2026-11-11", { amountMinor: null, stopSell: true });
    expect(quoteStay(plan(), roomType, request("2026-11-10", "2026-11-12"), list).outcome).toBe(
      "restricted",
    );
  });

  it("violation messages are Spanish and name the date", () => {
    const list = patchDay(base(), "2026-11-12", { stopSell: true });
    const q = quoteStay(plan(), roomType, request("2026-11-10", "2026-11-14"), list);
    expect(q.outcome === "restricted" && q.violations[0]?.message).toContain("12/11/2026");
  });
});

describe("exact nightly money arithmetic", () => {
  it("charges extra guests adults first, then children beyond free places", () => {
    const list = rules("2026-11-10", "2026-11-11", {
      extraAdultMinor: "1500",
      extraChildMinor: "500",
    });
    const one = quoted(
      quoteStay(plan(), roomType, request("2026-11-10", "2026-11-11", 1, 2), list),
    );
    expect([one.nightly[0]!.extraAdults, one.nightly[0]!.extraChildren]).toEqual([0, 1]);
    expect(one.nightly[0]!.room.amountMinor).toBe("10500");
    const three = quoted(
      quoteStay(plan(), roomType, request("2026-11-10", "2026-11-11", 3, 0), list),
    );
    expect(three.nightly[0]!.room.amountMinor).toBe("11500");
  });

  it("adds exclusive percentage and fixed components per night and per stay", () => {
    const p = plan({
      charges: [
        tax(1300),
        {
          code: "pp",
          label: "Por persona",
          kind: "fee",
          included: false,
          calculation: { type: "fixed_per_person_night", amountMinor: "100" },
        },
        {
          code: "stay",
          label: "Por estadía",
          kind: "fee",
          included: false,
          calculation: { type: "fixed_per_stay", amountMinor: "2500" },
        },
      ],
    });
    const list = patchDay(rules("2026-11-10", "2026-11-12"), "2026-11-11", {
      amountMinor: "10001",
    });
    const q = quoted(quoteStay(p, roomType, request("2026-11-10", "2026-11-12"), list));
    // night 1: 10000 + 1300 tax + 200 pp; night 2: 10001 + 1300 (1300.13) + 200
    expect(q.nightly.map((n) => n.total.amountMinor)).toEqual(["11500", "11501"]);
    expect(q.roomTotal.amountMinor).toBe("20001");
    expect(q.componentTotals.map((c) => [c.code, c.amount.amountMinor])).toEqual([
      ["tax", "2600"],
      ["pp", "400"],
      ["stay", "2500"],
    ]);
    expect(q.addedTotal.amountMinor).toBe("5500");
    expect(q.includedTotal.amountMinor).toBe("0");
    expect(q.total.amountMinor).toBe("25501");
  });

  it("extracts included taxes without changing the room total", () => {
    const p = plan({ charges: [tax(1300, true, "iva"), tax(200, true, "otro")] });
    const list = rules("2026-11-10", "2026-11-11", { amountMinor: "11500" });
    const q = quoted(quoteStay(p, roomType, request("2026-11-10", "2026-11-11"), list));
    // 11500 * 1300 / 11500 = 1300; 11500 * 200 / 11500 = 200
    expect(q.nightly[0]!.components.map((c) => c.amount.amountMinor)).toEqual(["1300", "200"]);
    expect(q.includedTotal.amountMinor).toBe("1500");
    expect(q.total.amountMinor).toBe("11500");
  });

  it("stays exact beyond Number.MAX_SAFE_INTEGER", () => {
    const list = rules("2026-11-10", "2026-11-13", { amountMinor: "9007199254740993" });
    const q = quoted(quoteStay(plan(), roomType, request("2026-11-10", "2026-11-13"), list));
    expect(q.total.amountMinor).toBe("27021597764222979");
  });

  it("records plan and nightly rule revisions as evidence", () => {
    const q = quoted(
      quoteStay(
        plan(),
        roomType,
        request("2026-11-10", "2026-11-11"),
        rules("2026-11-10", "2026-11-11"),
      ),
    );
    expect(q.ratePlanRevision).toBe(4);
    expect(q.nightly[0]!.ruleRevision).toBe(3);
  });
});

describe("currency separation", () => {
  it("groups totals per currency and never sums different currencies", () => {
    const usd = quoted(
      quoteStay(
        plan(),
        roomType,
        request("2026-11-10", "2026-11-11"),
        rules("2026-11-10", "2026-11-11"),
      ),
    );
    const crc = quoted(
      quoteStay(
        plan({ currency: parseCurrency("CRC") }),
        roomType,
        request("2026-11-10", "2026-11-12"),
        rules("2026-11-10", "2026-11-12"),
      ),
    );
    expect(totalsByCurrency([usd, crc, usd])).toEqual([money(20000n, "CRC"), money(20000n, "USD")]);
    expect(() => addMoney(usd.total, crc.total)).toThrow(RangeError);
    expect(crc.nightly.every((n) => n.total.currency === "CRC")).toBe(true);
  });

  it("guards the request against a different plan or room type", () => {
    expect(() =>
      quoteStay(
        plan(),
        roomType,
        { ...request("2026-11-10", "2026-11-11"), ratePlanId: "other" },
        [],
      ),
    ).toThrow(RangeError);
    expect(addDays(d("2026-11-10"), 1)).toBe("2026-11-11");
  });
});
