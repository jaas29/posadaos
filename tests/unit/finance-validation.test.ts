import { describe, expect, it } from "vitest";
import { minorAmountSchema } from "@/modules/finance/validation";

describe("finance integer boundary", () => {
  it("keeps integer strings exact and gives every accepted new entry a representable inverse", () => {
    for (const amount of ["9007199254740993", "9223372036854775807", "-9223372036854775807"]) {
      const parsed = minorAmountSchema.parse(amount);
      expect(parsed).toBe(amount);
      expect(minorAmountSchema.parse((-BigInt(parsed)).toString())).toBe(
        (-BigInt(amount)).toString(),
      );
    }
    expect(minorAmountSchema.parse("-0")).toBe("0");
  });
  it("rejects JS numbers, fractional/scientific notation and overflow", () => {
    for (const amount of [
      9007199254740992,
      "9223372036854775808",
      "-9223372036854775808",
      "01",
      "1.00",
      "1e3",
      "+100",
      "1,000",
      "--1",
    ])
      expect(minorAmountSchema.safeParse(amount).success, String(amount)).toBe(false);
  });
});
