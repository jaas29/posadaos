import { describe, expect, it } from "vitest";
import {
  balanceState,
  folioTotals,
  parseMajorAmount,
  parseSignedMajorAmount,
  postEntrySchema,
  reversibleEntryIds,
  signedAmount,
  type LedgerEntry,
} from "@/modules/finance";
import { mapFinanceError } from "@/modules/finance/errors";

const entry = (
  id: string,
  kind: LedgerEntry["kind"],
  amountMinor: string,
  extra: Partial<LedgerEntry> = {},
): LedgerEntry => ({ id, kind, amountMinor, reversesEntryId: null, isDeposit: false, ...extra });

describe("major-unit input is converted exactly", () => {
  it("accepts comma or dot decimals up to the currency scale", () => {
    expect(parseMajorAmount("125,50", 2)).toEqual({ ok: true, minor: "12550" });
    expect(parseMajorAmount("125.5", 2)).toEqual({ ok: true, minor: "12550" });
    expect(parseMajorAmount(" 7 ", 2)).toEqual({ ok: true, minor: "700" });
    expect(parseMajorAmount("1250", 0)).toEqual({ ok: true, minor: "1250" });
    expect(parseMajorAmount("0,125", 3)).toEqual({ ok: true, minor: "125" });
    // Beyond Number.MAX_SAFE_INTEGER stays exact.
    expect(parseMajorAmount("90071992547409,93", 2)).toEqual({
      ok: true,
      minor: "9007199254740993",
    });
  });
  it("rejects signs, separators, extra decimals, zero and overflow", () => {
    for (const bad of ["-5", "+5", "1.000,00", "1e3", "12,345", "0", "0,00", "", "abc"]) {
      expect(parseMajorAmount(bad, 2).ok, bad).toBe(false);
    }
    expect(parseMajorAmount("5,5", 0)).toMatchObject({ ok: false });
    expect(parseMajorAmount("92233720368547758,08", 2)).toMatchObject({ ok: false });
  });
  it("signed opening balances allow credit and exact zero", () => {
    expect(parseSignedMajorAmount("-45,00", 2)).toEqual({ ok: true, minor: "-4500" });
    expect(parseSignedMajorAmount("−3", 2)).toEqual({ ok: true, minor: "-300" });
    expect(parseSignedMajorAmount("0", 2)).toEqual({ ok: true, minor: "0" });
    expect(parseSignedMajorAmount("-0,00", 2)).toEqual({ ok: true, minor: "0" });
    expect(parseSignedMajorAmount("--3", 2).ok).toBe(false);
  });
});

describe("approved sign convention", () => {
  it("charges/taxes/refunds increase, payments decrease, adjustments need a direction", () => {
    expect(signedAmount("charge", "1000")).toBe("1000");
    expect(signedAmount("tax", "130")).toBe("130");
    expect(signedAmount("refund", "500")).toBe("500");
    expect(signedAmount("payment", "1000")).toBe("-1000");
    expect(signedAmount("adjustment", "25", "decrease")).toBe("-25");
    expect(signedAmount("adjustment", "25", "increase")).toBe("25");
    expect(() => signedAmount("adjustment", "25")).toThrow();
    expect(() => signedAmount("charge", "0")).toThrow();
  });
  it("validates payment method, external reference, deposits and directions in Spanish", () => {
    const base = {
      idempotencyKey: "key-12345678",
      folioId: "00000000-0000-4000-8000-000000000001",
      amountMinor: "100",
      currency: "USD",
      description: "Pago",
      reason: "Recepción",
    };
    expect(postEntrySchema.safeParse({ ...base, kind: "payment" }).error?.issues[0]?.path).toEqual([
      "paymentMethod",
    ]);
    expect(
      postEntrySchema.safeParse({ ...base, kind: "payment", paymentMethod: "external" }).error
        ?.issues[0]?.message,
    ).toMatch(/referencia/);
    expect(postEntrySchema.safeParse({ ...base, kind: "charge", isDeposit: true }).success).toBe(
      false,
    );
    expect(postEntrySchema.safeParse({ ...base, kind: "adjustment" }).success).toBe(false);
    expect(postEntrySchema.safeParse({ ...base, kind: "charge", reason: "  " }).success).toBe(
      false,
    );
    expect(
      postEntrySchema.safeParse({ ...base, kind: "charge", amountMinor: "-100" }).success,
    ).toBe(false);
    expect(
      postEntrySchema.safeParse({
        ...base,
        kind: "payment",
        paymentMethod: "cash",
        isDeposit: true,
      }).success,
    ).toBe(true);
  });
});

describe("folio totals separate earned revenue from cash movement", () => {
  it("attributes reversals to the original kind and keeps the balance exact", () => {
    const entries = [
      entry("c1", "charge", "20000"),
      entry("t1", "tax", "2600"),
      entry("d1", "payment", "-5000", { isDeposit: true }),
      entry("p1", "payment", "-10000"),
      entry("c2", "charge", "3000"),
      entry("r1", "reversal", "-3000", { reversesEntryId: "c2" }),
      entry("f1", "refund", "1000"),
      entry("a1", "adjustment", "-600"),
    ];
    expect(folioTotals(entries)).toEqual({
      chargesMinor: "20000",
      taxesMinor: "2600",
      adjustmentsMinor: "-600",
      paymentsMinor: "15000",
      depositsMinor: "5000",
      refundsMinor: "1000",
      balanceMinor: "8000",
    });
    expect(reversibleEntryIds(entries)).toEqual(new Set(["c1", "t1", "d1", "p1", "f1", "a1"]));
  });
  it("reversed deposits reduce deposits and large balances stay exact", () => {
    const entries = [
      entry("c", "charge", "9223372036854775807"),
      entry("c2", "charge", "9223372036854775807"),
      entry("d", "payment", "-100", { isDeposit: true }),
      entry("x", "reversal", "100", { reversesEntryId: "d" }),
    ];
    const t = folioTotals(entries);
    expect(t.balanceMinor).toBe("18446744073709551614");
    expect(t.depositsMinor).toBe("0");
    expect(t.paymentsMinor).toBe("0");
  });
  it("labels balance state without treating unknown as zero", () => {
    expect(balanceState("1")).toBe("outstanding");
    expect(balanceState("0")).toBe("settled");
    expect(balanceState("-1")).toBe("credit");
  });
});

describe("finance database errors map to explicit Spanish outcomes", () => {
  const err = (code: string, message: string, details: string | null = null) => ({
    code,
    message,
    details: details as string,
    hint: null as unknown as string,
  });
  it("covers denial, double reversal, reconciliation mismatch and immutability", () => {
    expect(mapFinanceError(err("PT403", "permission_denied"))).toMatchObject({
      status: "denied",
      code: "permission_denied",
    });
    expect(
      mapFinanceError(err("PT422", "validation_failed", "entry_already_reversed")),
    ).toMatchObject({ status: "validation", message: expect.stringMatching(/ya fue revertido/) });
    expect(
      mapFinanceError(err("PT422", "validation_failed", "reported_balance_mismatch")),
    ).toMatchObject({ code: "reported_balance_mismatch" });
    expect(mapFinanceError(err("PT409", "import_summary_already_reconciled"))).toMatchObject({
      status: "conflict",
      code: "import_summary_already_reconciled",
    });
    expect(mapFinanceError(err("PT404", "entry_not_found"))).toMatchObject({
      status: "not_found",
      message: "El movimiento no existe en este folio.",
    });
    expect(mapFinanceError(err("42501", "financial_history_immutable"))).toMatchObject({
      status: "denied",
      message: expect.stringMatching(/no se editan ni se borran/),
    });
    expect(mapFinanceError(err("08006", "connection lost")).status).toBe("retryable_failure");
  });
});
