import { describe, expect, it } from "vitest";
import {
  addDays,
  eachNight,
  isLocalDate,
  localToday,
  nightsBetween,
  parseLocalDate,
  rangesOverlap,
} from "@/contracts/dates";

const d = parseLocalDate;

describe("local hotel dates", () => {
  it("rejects impossible calendar dates", () => {
    expect(isLocalDate("2026-02-29")).toBe(false);
    expect(isLocalDate("2028-02-29")).toBe(true);
    expect(isLocalDate("2026-13-01")).toBe(false);
    expect(isLocalDate("30/10/2026")).toBe(false);
  });

  it("counts nights across month and year boundaries", () => {
    expect(nightsBetween(d("2026-12-30"), d("2027-01-02"))).toBe(3);
    expect(eachNight(d("2026-10-30"), d("2026-11-02"))).toEqual([
      "2026-10-30",
      "2026-10-31",
      "2026-11-01",
    ]);
    expect(addDays(d("2026-12-31"), 1)).toBe("2027-01-01");
  });

  it("treats [arrival, departure) as half-open: same-day turnover does not overlap", () => {
    const first = { arrival: d("2026-10-28"), departure: d("2026-10-30") };
    const turnover = { arrival: d("2026-10-30"), departure: d("2026-11-01") };
    const overlapping = { arrival: d("2026-10-29"), departure: d("2026-10-31") };
    expect(rangesOverlap(first, turnover)).toBe(false);
    expect(rangesOverlap(first, overlapping)).toBe(true);
  });

  it("derives today in the property time zone, not UTC", () => {
    // 2026-10-31 03:30 UTC is still 2026-10-30 21:30 in Costa Rica (UTC-6).
    const instant = new Date("2026-10-31T03:30:00Z");
    expect(localToday("America/Costa_Rica", instant)).toBe("2026-10-30");
    expect(localToday("UTC", instant)).toBe("2026-10-31");
  });
});
