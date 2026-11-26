import { describe, expect, it } from "vitest";
import {
  bookingToEvent,
  changedFields,
  createNestizClient,
  deltaRanges,
  idempotencyKeyFor,
  isTestKey,
  readNestizConfig,
  signNestizPayload,
  splitOccupants,
  verifyNestizSignature,
  type NestizBooking,
} from "@/modules/channels/nestiz";

const booking = (over: Partial<NestizBooking> = {}): NestizBooking => ({
  id: "bk_1",
  listing_id: "lst_1",
  property_id: "prop_1",
  platform: "booking",
  status: "confirmed",
  arrival: "2027-01-10",
  departure: "2027-01-12",
  guest: { name: "Huésped Ficticio", email: "f@example.test", phone: null },
  adults: 2,
  children: 0,
  rooms: 1,
  rate_plan_id: "standard",
  amount: 285.5,
  currency: "USD",
  ota_reservation_code: "HMXX",
  notes: null,
  revision: 1,
  ...over,
});

describe("Nestiz signature", () => {
  const secret = "whsec_unit_test_secret_value";
  const body = '{"id":"evt_1"}';
  const now = 1_800_000_000_000;
  const t = now / 1000;
  it("accepts a valid signature inside the window", () => {
    expect(verifyNestizSignature(body, signNestizPayload(secret, t, body), secret, now)).toBe("ok");
  });
  it("rejects a wrong secret, a changed body, an old timestamp and malformed headers", () => {
    expect(
      verifyNestizSignature(body, signNestizPayload("other_secret_value_x", t, body), secret, now),
    ).toBe("mismatch");
    expect(verifyNestizSignature(`${body} `, signNestizPayload(secret, t, body), secret, now)).toBe(
      "mismatch",
    );
    expect(verifyNestizSignature(body, signNestizPayload(secret, t - 301, body), secret, now)).toBe(
      "expired",
    );
    expect(verifyNestizSignature(body, "t=abc,v1=zz", secret, now)).toBe("malformed");
    expect(verifyNestizSignature(body, null, secret, now)).toBe("missing");
  });
});

describe("Nestiz booking mapping", () => {
  it("keeps the real platform, OTA code and revision; amounts become exact minor units", () => {
    const e = bookingToEvent(booking())!;
    expect(e).toMatchObject({
      externalReservationId: "bk_1",
      version: 1,
      status: "new",
      origin: "booking",
      otaReservationCode: "HMXX",
      totalMinor: "28550",
      currency: "USD",
    });
    expect(e.notes).toContain("Booking.com");
    expect(bookingToEvent(booking({ revision: 3 }))!.status).toBe("modified");
    expect(bookingToEvent(booking({ status: "cancelled", revision: 2 }))!.status).toBe("cancelled");
  });
  it("never imports PosadaOS's own direct-booking mirrors", () => {
    expect(bookingToEvent(booking({ platform: "direct" }))).toBeNull();
  });
  it("splits guests over rooms with at least one adult per room", () => {
    const e = bookingToEvent(booking({ rooms: 3, adults: 5, children: 1 }))!;
    expect(e.rooms.map((r) => r.adults)).toEqual([2, 2, 1]);
    expect(e.rooms.map((r) => r.children)).toEqual([1, 0, 0]);
    expect(splitOccupants(1, 2, 1)).toEqual([1, 1]);
  });
  it("uses zero decimals for CLP", () => {
    expect(bookingToEvent(booking({ currency: "CLP", amount: 45000 }))!.totalMinor).toBe("45000");
  });
});

describe("Nestiz calendar deltas", () => {
  it("sends only changed fields, grouped into ranges of consecutive identical changes", () => {
    const nights = ["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-05"].map((date) => ({
      date,
      fields: { rate: 100, min_stay: 2 },
    }));
    const pushed = { "2027-01-02": { rate: 100, min_stay: 2 } };
    const { ranges } = deltaRanges(nights, pushed);
    expect(ranges).toEqual([
      { from: "2027-01-01", to: "2027-01-01", rate: 100, min_stay: 2 },
      { from: "2027-01-03", to: "2027-01-03", rate: 100, min_stay: 2 },
      { from: "2027-01-05", to: "2027-01-05", rate: 100, min_stay: 2 },
    ]);
    expect(changedFields({ rate: 120, closed: false }, { rate: 100, closed: false })).toEqual({
      rate: 120,
    });
    expect(
      deltaRanges(nights, Object.fromEntries(nights.map((n) => [n.date, n.fields]))).ranges,
    ).toEqual([]);
  });
});

describe("Nestiz configuration guard", () => {
  it("only accepts test keys and test mode", () => {
    expect(isTestKey("nz_test_abcdefgh")).toBe(true);
    expect(isTestKey("nz_live_abcdefgh")).toBe(false);
    expect(readNestizConfig({}).state).toBe("unconfigured");
    expect(
      readNestizConfig({
        POSADA_NESTIZ_MODE: "test",
        POSADA_NESTIZ_API_KEY: "nz_test_abcdefgh",
        POSADA_NESTIZ_ACCOUNT_REF: "demo-nestiz",
        POSADA_DEMO_MODE: "1",
      }),
    ).toMatchObject({ state: "unconfigured", reason: "demo_mode" });
    expect(() =>
      createNestizClient({ baseUrl: "https://nestiz.fr/api/v1", apiKey: "nz_live_x12345678" }),
    ).toThrow();
  });
  it("derives a stable Idempotency-Key from the job key", () => {
    expect(idempotencyKeyFor("outbox:v1:a")).toBe(idempotencyKeyFor("outbox:v1:a"));
    expect(idempotencyKeyFor("outbox:v1:a")).not.toBe(idempotencyKeyFor("outbox:v1:b"));
    expect(idempotencyKeyFor("x")).toHaveLength(48);
  });
});
