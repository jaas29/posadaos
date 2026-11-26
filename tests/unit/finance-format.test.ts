import { describe, expect, it } from "vitest";
import { formatFinanceMoney, minorUnitExample } from "@/modules/finance/format";

describe("exact finance presentation", () => {
  it("preserves cents beyond Number.MAX_SAFE_INTEGER, signs and huge summed balances", () => {
    expect(formatFinanceMoney("9007199254740993", "USD").replace(/\s/g, " ")).toBe(
      "USD 90 071 992 547 409,93",
    );
    expect(formatFinanceMoney("-700", "USD")).toBe("USD −7,00");
    expect(formatFinanceMoney("18446744073709551614", "CRC").replace(/\s/g, " ")).toBe(
      "CRC 184 467 440 737 095 516,14",
    );
    expect(formatFinanceMoney("0", "USD")).toBe("USD 0,00");
  });
  it("uses currency minor-unit scales explicitly rather than imposing two decimals", () => {
    expect(formatFinanceMoney("125", "JPY")).toBe("JPY 125");
    expect(formatFinanceMoney("125", "KWD")).toBe("KWD 0,125");
    expect(minorUnitExample("USD")).toBe("100 unidades menores = USD 1,00");
    // The configured property scale overrides the ISO default.
    expect(formatFinanceMoney("12345", "CRC", 2).replace(/\s/g, " ")).toBe("CRC 123,45");
    expect(formatFinanceMoney("12345", "USD", 0).replace(/\s/g, " ")).toBe("USD 12 345");
  });
  it("rejects fractional, scientific, numeric and currency-ambiguous amounts", () => {
    expect(() => formatFinanceMoney("1.5", "USD")).toThrow();
    expect(() => formatFinanceMoney("1e3", "USD")).toThrow();
    expect(() => formatFinanceMoney("100", "usd")).toThrow();
  });
});
