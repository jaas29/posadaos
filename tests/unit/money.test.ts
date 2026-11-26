import { describe, expect, it } from "vitest";
import { addMoney, money, toMinor } from "@/contracts/money";

describe("money", () => {
  it("keeps integer minor units exact beyond Number.MAX_SAFE_INTEGER", () => {
    const big = money("9007199254740993", "CRC");
    expect(toMinor(addMoney(big, money(1n, "CRC")))).toBe(9007199254740994n);
    expect(JSON.parse(JSON.stringify(big))).toEqual({
      amountMinor: "9007199254740993",
      currency: "CRC",
    });
  });

  it("refuses to mix currencies or accept fractional amounts", () => {
    expect(() => addMoney(money(100n, "USD"), money(100n, "CRC"))).toThrow(/USD y CRC/);
    expect(() => money("10.50", "USD")).toThrow();
    expect(() => money(1n, "usd")).toThrow();
  });
});
