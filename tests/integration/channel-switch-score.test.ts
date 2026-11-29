// Unit cases for the production SQL scorer, run against the local database.
import { afterAll, describe, expect, it } from "vitest";
import { adminDb } from "./helpers";

const db = adminDb();
afterAll(() => db.end());

const imported = {
  name: "María-José Fictícia Sol",
  origin: "booking",
  arrival: "2027-06-02",
  departure: "2027-06-05",
  types: ["standard"],
  adults: 2,
  children: 1,
  physicalRooms: ["101"],
  totalMinor: "10000",
  currency: "USD",
};
const channel = {
  ...imported,
  name: "SOL maria Jose Ficticia",
  source: " Booking.com (Hotel Collect) ",
};

async function score(overrides: Record<string, unknown> = {}) {
  const { rows } = await db.query("select private.channel_switch_score($1, $2) as result", [
    { ...channel, ...overrides },
    imported,
  ]);
  return rows[0].result;
}

describe("switch day scoring", () => {
  it("normalizes accents, case, punctuation and order of names", async () => {
    const { rows } = await db.query("select private.channel_switch_name($1) as normalized", [
      "  MARÍA-José, Ficti\u0301cia SOL ",
    ]);
    expect(rows[0].normalized).toBe("ficticia jose maria sol");
    expect(await score()).toEqual({ score: 115, safe: true, plausible: true, differences: [] });
  });

  it("uses a same-currency tolerance of 1% and retains conflicting evidence for review", async () => {
    expect(await score({ totalMinor: "10100" })).toMatchObject({ safe: true, differences: [] });
    expect(await score({ totalMinor: "10101" })).toMatchObject({
      safe: false,
      plausible: true,
      differences: ["amount"],
    });
    expect(
      await score({
        currency: "EUR",
        departure: "2027-06-06",
        physicalRooms: ["102"],
        adults: 3,
        types: ["family"],
      }),
    ).toMatchObject({
      safe: false,
      plausible: true,
      differences: ["dates", "rooms", "occupancy", "physical", "amount"],
    });
  });

  it("holds missing and partially matching names for review and rejects unrelated evidence", async () => {
    expect(
      await score({ name: null, arrival: "2027-07-02", departure: "2027-07-05" }),
    ).toMatchObject({ safe: false, plausible: true });
    expect(await score({ name: "María Ficticia Luna" })).toMatchObject({
      safe: false,
      plausible: true,
      differences: ["name"],
    });
    expect(await score({ name: "Persona Nueva Inventada" })).toMatchObject({
      safe: false,
      plausible: false,
    });
    expect(await score({ source: "Expedia (Hotel Collect)" })).toMatchObject({
      safe: false,
      differences: ["origin"],
    });
  });
});
