// P09 pure rules: transitions, totals, commission, charge state and the deterministic
// finance request that makes the folio charge exactly-once.
import { describe, expect, it } from "vitest";
import {
  canApply,
  chargeEntryInput,
  chargeState,
  commission,
  confirmSchema,
  financeKeys,
  lineTotal,
  mapExperienceError,
  requestSchema,
  type ChargeableBooking,
} from "@/modules/experiences";
import { postEntrySchema } from "@/modules/finance";

const booking: ChargeableBooking = {
  id: "8c7f4a59-1b2c-4d3e-9f00-0123456789ab",
  kind: "tour",
  itemName: "Caminata al mirador",
  serviceDate: "2027-12-02",
  startTime: "08:00:00",
  pax: 2,
  totalMinor: "13000",
  currency: "USD",
  supplierName: "Aventuras Volcán Demo",
  supplierReference: "AAD-123",
};
const folioId = "11111111-2222-4333-8444-555555555555";

describe("supplier confirmation transitions", () => {
  it("only a pending request can be confirmed, declined or changed", () => {
    expect(canApply("confirm", "requested")).toBe(true);
    expect(canApply("decline", "requested")).toBe(true);
    expect(canApply("change", "requested")).toBe(true);
    for (const status of ["confirmed", "declined", "cancelled"] as const) {
      expect(canApply("confirm", status)).toBe(false);
      expect(canApply("decline", status)).toBe(false);
      expect(canApply("change", status)).toBe(false);
    }
  });
  it("pending and confirmed bookings can be cancelled; closed ones cannot", () => {
    expect(canApply("cancel", "requested")).toBe(true);
    expect(canApply("cancel", "confirmed")).toBe(true);
    expect(canApply("cancel", "declined")).toBe(false);
    expect(canApply("cancel", "cancelled")).toBe(false);
  });
});

describe("money", () => {
  it("totals are exact integer minor units per person or per service", () => {
    expect(lineTotal("6500", "per_person", 3)).toBe("19500");
    expect(lineTotal("18000", "per_booking", 5)).toBe("18000");
    expect(lineTotal("900719925474099300", "per_person", 2)).toBe("1801439850948198600");
    expect(() => lineTotal("100", "per_person", 0)).toThrow(RangeError);
  });
  it("commission is shown only when the supplier cost is known", () => {
    expect(commission("13000", "10000")).toBe("3000");
    expect(commission("13000", null)).toBeNull();
  });
});

describe("charge state", () => {
  it("cancelling keeps a posted charge until it is explicitly reversed", () => {
    expect(chargeState({ status: "requested", chargeEntryId: null, reversalEntryId: null })).toBe(
      "not_due",
    );
    expect(chargeState({ status: "confirmed", chargeEntryId: null, reversalEntryId: null })).toBe(
      "pending",
    );
    expect(chargeState({ status: "cancelled", chargeEntryId: "e1", reversalEntryId: null })).toBe(
      "posted",
    );
    expect(chargeState({ status: "cancelled", chargeEntryId: "e1", reversalEntryId: "r1" })).toBe(
      "reversed",
    );
    expect(chargeState({ status: "declined", chargeEntryId: null, reversalEntryId: null })).toBe(
      "not_due",
    );
  });
});

describe("exactly-once folio request", () => {
  it("a repeated submit builds a byte-identical finance request with a booking-derived key", () => {
    const first = chargeEntryInput(booking, folioId);
    const second = chargeEntryInput({ ...booking }, folioId);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first.idempotencyKey).toBe(`exp-charge:${booking.id}`);
    expect(first).toMatchObject({
      kind: "charge",
      amountMinor: "13000",
      currency: "USD",
      sourceReference: `experiencia:${booking.id}`,
    });
    expect(first.reason).toContain("AAD-123");
    expect(first.description).toBe("Tour: Caminata al mirador · 2027-12-02 08:00 · 2 pax");
  });
  it("is a valid finance postEntry input", () => {
    expect(postEntrySchema.safeParse(chargeEntryInput(booking, folioId)).success).toBe(true);
  });
  it("derives stable keys within the finance key length", () => {
    expect(financeKeys.folio("r", "USD")).toBe("exp-folio:r:USD");
    expect(financeKeys.reverse(booking.id, crypto.randomUUID()).length).toBeLessThanOrEqual(200);
  });
});

describe("input validation (Spanish)", () => {
  const base = {
    idempotencyKey: crypto.randomUUID(),
    reservationId: crypto.randomUUID(),
    itemId: crypto.randomUUID(),
    serviceDate: "2027-12-02",
    startTime: "08:00",
    pax: 2,
  };
  it("accepts a well-formed request and normalizes optional blanks", () => {
    const parsed = requestSchema.parse({ ...base, guestId: "", pickupTime: "", notes: " " });
    expect(parsed.guestId).toBeUndefined();
    expect(parsed.pickupTime).toBeUndefined();
    expect(parsed.notes).toBeUndefined();
  });
  it("rejects bad pax, time and dates with Spanish messages", () => {
    expect(requestSchema.safeParse({ ...base, pax: 0 }).error?.issues[0]?.message).toBe(
      "Debe haber al menos una persona.",
    );
    expect(requestSchema.safeParse({ ...base, startTime: "25:00" }).error?.issues[0]?.message).toBe(
      "Ingrese una hora válida (HH:MM).",
    );
    expect(
      requestSchema.safeParse({ ...base, serviceDate: "2027-02-30" }).error?.issues[0]?.message,
    ).toBe("Ingrese una fecha válida (AAAA-MM-DD).");
  });
  it("confirmation requires the supplier reference", () => {
    const result = confirmSchema.safeParse({
      idempotencyKey: crypto.randomUUID(),
      bookingId: crypto.randomUUID(),
      expectedRevision: 1,
      supplierReference: "  ",
    });
    expect(result.error?.issues[0]?.message).toBe(
      "Indique la referencia de confirmación del proveedor.",
    );
  });
});

describe("database error mapping", () => {
  it("capacity, stale revisions, transitions and denials have explicit Spanish outcomes", () => {
    const capacity = mapExperienceError({
      code: "PT409",
      message: "experience_capacity_exceeded",
      details: JSON.stringify({ capacity: 12, used: 11, requested: 2 }),
      hint: "",
    });
    expect(capacity).toMatchObject({ status: "validation", code: "experience_capacity_exceeded" });
    expect(capacity.message).toContain("Quedan 1 cupos de 12");
    expect(
      mapExperienceError({ code: "PT409", message: "stale_revision", details: "", hint: "" }),
    ).toMatchObject({ status: "conflict", code: "stale_revision" });
    expect(
      mapExperienceError({
        code: "PT422",
        message: "validation_failed",
        details: "transition_invalid",
        hint: "",
      }),
    ).toMatchObject({
      status: "validation",
      message: "El estado actual de la solicitud no permite esta acción.",
    });
    expect(
      mapExperienceError({ code: "PT403", message: "permission_denied", details: "", hint: "" }),
    ).toMatchObject({ status: "denied", code: "permission_denied" });
    expect(
      mapExperienceError({ code: "PT404", message: "booking_not_found", details: "", hint: "" }),
    ).toMatchObject({ status: "not_found", code: "booking_not_found" });
  });
});
