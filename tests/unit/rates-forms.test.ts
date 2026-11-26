// UI form mapping against the labeled FIXTURE rate repository (no database, no browser).
import { describe, expect, it } from "vitest";
import type { Actor } from "@/contracts/access";
import type { LocalDate } from "@/contracts/dates";
import {
  FIXTURE_PLAN_ID,
  createFixtureRateRepository,
  createRateService,
  decimalToMinor,
  formatMinor,
  minorToDecimal,
} from "@/modules/rates";
import {
  parseChangeForm,
  parsePlanForm,
  percentToBasisPoints,
  submitPlanConfig,
  submitQuote,
  submitRateChange,
} from "@/app/(staff)/tarifas/_lib/form";

const PROPERTY = "00000000-0000-4000-8000-00000000c001";
const TYPE = "00000000-0000-4000-8000-00000000d001";
const roomTypes = [{ id: TYPE, name: "Doble ficticia", maxOccupancy: 3 }];

const owner: Actor = {
  userId: "00000000-0000-4000-8000-00000000e001",
  email: null,
  displayName: "Propietaria ficticia",
  role: "owner",
  property: {
    id: PROPERTY,
    slug: "demo",
    name: "Propiedad ficticia",
    timezone: "America/Costa_Rica",
    defaultCurrency: "USD",
    isFixture: true,
  },
  permissions: new Set(["reservations.view", "rates.manage"]),
};

function service() {
  const repository = createFixtureRateRepository({
    propertyId: PROPERTY,
    currency: "USD",
    roomTypes,
    from: "2026-11-01" as LocalDate,
    nights: 60,
  });
  return createRateService({ repository, actor: owner, roomTypes });
}

let n = 0;
const fresh = () => `fresh-key-${(n += 1).toString().padStart(4, "0")}`;

const changeValues = (extra: Record<string, string> = {}) => ({
  ratePlanId: FIXTURE_PLAN_ID,
  roomTypeId: TYPE,
  firstNight: "2026-11-10",
  lastNight: "2026-11-11",
  expectedRevision: "1",
  idempotencyKey: "form-key-0001",
  reason: "Cambio ficticio",
  ...extra,
});

describe("money formatting helpers", () => {
  it("converts decimal input to exact minor units per currency", () => {
    expect(decimalToMinor("85", "USD")).toBe("8500");
    expect(decimalToMinor("85,5", "USD")).toBe("8550");
    expect(decimalToMinor("85.555", "USD")).toBeNull();
    expect(decimalToMinor("1500", "JPY")).toBe("1500");
    expect(decimalToMinor("1500.5", "JPY")).toBeNull();
    expect(decimalToMinor("-1", "USD")).toBeNull();
    expect(decimalToMinor("90071992547409.93", "USD")).toBe("9007199254740993");
    expect(minorToDecimal("9007199254740993", "USD")).toBe("90071992547409.93");
    expect(minorToDecimal("5", "USD")).toBe("0.05");
    expect(formatMinor("9007199254740993", "USD").replace(/\s/g, "")).toBe("USD90071992547409,93");
  });

  it("parses percentages to basis points", () => {
    expect(percentToBasisPoints("13")).toBe(1300);
    expect(percentToBasisPoints("13,25")).toBe(1325);
    expect(percentToBasisPoints("100")).toBe(10000);
    expect(percentToBasisPoints("100.01")).toBeNull();
    expect(percentToBasisPoints("1.234")).toBeNull();
  });
});

describe("rate change form (fixture)", () => {
  it("maps blank as unchanged, «-» as clear, inclusive last night to exclusive end", () => {
    const parsed = parseChangeForm(
      changeValues({
        amount: "95.50",
        minStay: "-",
        maxStay: "",
        stopSell: "si",
        closedToArrival: "no",
        weekdays: "5,6",
      }),
      "USD",
    );
    expect(parsed).toEqual({
      ok: true,
      input: expect.objectContaining({
        from: "2026-11-10",
        to: "2026-11-12",
        weekdays: [5, 6],
        expectedRevision: 1,
        patch: { amountMinor: "9550", minStay: null, stopSell: true, closedToArrival: false },
      }),
    });
  });

  it("rejects invalid amounts and inverted ranges with the field name", () => {
    expect(parseChangeForm(changeValues({ amount: "9.999" }), "USD")).toMatchObject({
      ok: false,
      field: "amount",
    });
    expect(parseChangeForm(changeValues({ lastNight: "2026-11-09" }), "USD")).toMatchObject({
      ok: false,
      field: "lastNight",
    });
    expect(parseChangeForm(changeValues({ includedOccupancy: "-" }), "USD")).toMatchObject({
      ok: false,
      field: "includedOccupancy",
    });
  });

  it("saves, then reports a stale revision with the current revision and preserves input", async () => {
    const rates = service();
    const saved = await submitRateChange(rates, changeValues({ amount: "70" }), "USD", fresh);
    expect(saved).toMatchObject({ status: "saved", saved: { revision: 2, nights: 2 } });
    const stale = await submitRateChange(
      rates,
      changeValues({ amount: "60", idempotencyKey: "form-key-0002" }),
      "USD",
      fresh,
    );
    expect(stale).toMatchObject({ status: "error", tone: "stale", currentRevision: 2 });
    expect(stale.values?.amount).toBe("60");
    expect(stale.idempotencyKey).not.toBe("form-key-0002");
  });

  it("maps service validation to the form field", async () => {
    const state = await submitRateChange(
      rates(),
      changeValues({ minStay: "5", maxStay: "2" }),
      "USD",
      fresh,
    );
    expect(state).toMatchObject({ status: "error", tone: "validation", field: "minStay" });
    function rates() {
      return service();
    }
  });
});

describe("quote form (fixture)", () => {
  it("returns a quoted, restricted or validation state", async () => {
    const rates = service();
    const quoted = await submitQuote(rates, {
      ratePlanId: FIXTURE_PLAN_ID,
      roomTypeId: TYPE,
      arrival: "2026-11-10",
      departure: "2026-11-12",
      adults: "2",
      children: "",
    });
    expect(quoted.status === "done" && quoted.quote?.outcome).toBe("quoted");
    const tooMany = await submitQuote(rates, {
      ratePlanId: FIXTURE_PLAN_ID,
      roomTypeId: TYPE,
      arrival: "2026-11-10",
      departure: "2026-11-12",
      adults: "4",
      children: "0",
    });
    expect(tooMany.quote?.outcome).toBe("restricted");
    const invalid = await submitQuote(rates, {
      ratePlanId: FIXTURE_PLAN_ID,
      roomTypeId: TYPE,
      arrival: "2026-11-12",
      departure: "2026-11-10",
      adults: "2",
      children: "0",
    });
    expect(invalid).toMatchObject({ status: "error", tone: "validation", field: "departure" });
  });
});

describe("plan configuration form (fixture)", () => {
  const planValues = (extra: Record<string, string> = {}) => ({
    idempotencyKey: "plan-key-0001",
    reason: "Plan ficticio",
    code: "nuevo",
    name: "Plan nuevo (ficticio)",
    currency: "crc",
    chargesStatus: "configured",
    stayLengthBasis: "every_night",
    "charge.0.label": "Impuesto ficticio",
    "charge.0.kind": "tax",
    "charge.0.calculation": "percent_of_room",
    "charge.0.value": "13",
    "charge.0.included": "si",
    "charge.1.label": "Cargo ficticio",
    "charge.1.kind": "fee",
    "charge.1.calculation": "fixed_per_stay",
    "charge.1.value": "2500",
    "charge.1.included": "no",
    ...extra,
  });

  it("parses currency, percentages and fixed amounts explicitly", () => {
    const parsed = parsePlanForm(planValues());
    expect(parsed).toMatchObject({
      ok: true,
      input: {
        code: "NUEVO",
        currency: "CRC",
        stayLengthBasis: "every_night",
        charges: [
          {
            label: "Impuesto ficticio",
            included: true,
            calculation: { type: "percent_of_room", basisPoints: 1300 },
          },
          {
            label: "Cargo ficticio",
            included: false,
            calculation: { type: "fixed_per_stay", amountMinor: "250000" },
          },
        ],
      },
    });
  });

  it("creates a plan, rejects an included per-stay fee and a currency change", async () => {
    const rates = service();
    const created = await submitPlanConfig(rates, planValues(), fresh);
    expect(created).toMatchObject({ status: "saved", saved: { created: true, revision: 1 } });

    const included = await submitPlanConfig(
      rates,
      planValues({ idempotencyKey: "plan-key-0002", code: "OTRO", "charge.1.included": "si" }),
      fresh,
    );
    expect(included).toMatchObject({ status: "error", tone: "validation" });

    const change = await submitPlanConfig(
      rates,
      planValues({
        idempotencyKey: "plan-key-0003",
        ratePlanId: created.saved!.ratePlanId,
        expectedRevision: "1",
        currency: "USD",
      }),
      fresh,
    );
    expect(change).toMatchObject({ status: "error", tone: "validation", field: "currency" });
  });
});
