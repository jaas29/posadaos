// P14/P15 unit evidence: runtime gating, exact money formatting, night-run compression, HTTP
// outcome classification and the (ASSUMED) Booking.com/Expedia mappings. No network.
import { describe, expect, it } from "vitest";
import {
  classifyHttp,
  createOtaConnector,
  decimalToMinor,
  minorToDecimal,
  readOtaRuntime,
  runsOf,
  type FetchLike,
} from "@/modules/channels/ota";
import {
  bookingAvailabilityXml,
  bookingRatesXml,
  mapBookingMessage,
  mapBookingReservation,
} from "@/modules/channels/providers/booking";
import { mapExpediaReservation } from "@/modules/channels/providers/expedia";
import type { DispatchedJob, HandlerContext } from "@/modules/channels";

describe("OTA runtime", () => {
  it("is unconfigured (needs-access) unless a loopback fake server is configured", () => {
    for (const env of [
      {},
      { POSADA_BOOKING_MODE: "live" },
      { POSADA_BOOKING_MODE: "test" },
      { POSADA_BOOKING_MODE: "fake", POSADA_BOOKING_ENDPOINT: "https://supply-xml.booking.com" },
      { POSADA_BOOKING_MODE: "fake", POSADA_BOOKING_ENDPOINT: "http://10.0.0.5:9000" },
      {
        POSADA_BOOKING_MODE: "fake",
        POSADA_BOOKING_ENDPOINT: "http://127.0.0.1:9000",
        POSADA_ENV_MODE: "live",
      },
      {
        POSADA_BOOKING_MODE: "fake",
        POSADA_BOOKING_ENDPOINT: "http://127.0.0.1:9000",
        POSADA_DEMO_MODE: "1",
      },
    ]) {
      const runtime = readOtaRuntime("booking", env);
      expect(runtime.state).toBe("unconfigured");
      expect(createOtaConnector(runtime)).toBeNull();
    }
    const ok = readOtaRuntime("expedia", {
      POSADA_EXPEDIA_MODE: "fake",
      POSADA_EXPEDIA_ENDPOINT: "http://127.0.0.1:9000/ignored",
    });
    expect(ok).toMatchObject({
      state: "configured",
      mode: "fake",
      endpoint: "http://127.0.0.1:9000",
    });
  });

  it("explains the access gate in Spanish", () => {
    const r = readOtaRuntime("booking", {});
    expect(r.state === "unconfigured" && r.message).toContain("Pendiente de acceso");
  });
});

describe("formatting", () => {
  it("converts minor units exactly", () => {
    expect(minorToDecimal("12345", 2)).toBe("123.45");
    expect(minorToDecimal("5", 2)).toBe("0.05");
    expect(minorToDecimal("900719925474099199", 2)).toBe("9007199254740991.99");
    expect(minorToDecimal("-150", 2)).toBe("-1.50");
    expect(minorToDecimal("7", 0)).toBe("7");
    expect(decimalToMinor("199.90", 2)).toBe("19990");
    expect(decimalToMinor("199.905", 2)).toBeNull();
    expect(decimalToMinor("abc", 2)).toBeNull();
  });

  it("groups consecutive equal nights only", () => {
    const nights = [
      { date: "2026-12-01", v: 1 },
      { date: "2026-12-02", v: 1 },
      { date: "2026-12-04", v: 1 },
      { date: "2026-12-05", v: 2 },
    ];
    expect(runsOf(nights, (n) => String(n.v)).map(({ start, end }) => [start, end])).toEqual([
      ["2026-12-01", "2026-12-02"],
      ["2026-12-04", "2026-12-04"],
      ["2026-12-05", "2026-12-05"],
    ]);
  });
});

describe("HTTP classification", () => {
  const res = (status: number) => ({
    kind: "response" as const,
    status,
    body: "",
    retryAfterMs: 2000,
  });
  it("never treats a lost or ambiguous response as success", () => {
    expect(classifyHttp(res(200), { idempotent: false })).toBe("ok");
    expect(classifyHttp({ kind: "timeout" }, { idempotent: true })).toMatchObject({
      kind: "unknown",
    });
    expect(classifyHttp({ kind: "network_error" }, { idempotent: false })).toMatchObject({
      kind: "unknown",
    });
    expect(classifyHttp(res(503), { idempotent: true })).toMatchObject({ kind: "retryable" });
    expect(classifyHttp(res(503), { idempotent: false })).toMatchObject({ kind: "unknown" });
    expect(classifyHttp(res(429), { idempotent: false })).toEqual({
      kind: "retryable",
      code: "provider_rate_limited",
      retryAfterMs: 2000,
    });
    expect(classifyHttp(res(401), { idempotent: true })).toMatchObject({
      kind: "terminal",
      code: "provider_auth_rejected",
    });
    expect(classifyHttp(res(400), { idempotent: true })).toMatchObject({ kind: "terminal" });
  });
});

describe("Booking.com mapping (ASSUMED shapes)", () => {
  it("builds escaped OTA XML with runs", () => {
    const xml = bookingAvailabilityXml(
      {
        kind: "inventory.publish",
        hotelId: 'H"1',
        externalRoomId: "R&1",
        from: "2026-12-01",
        nights: [
          { date: "2026-12-01", available: 2 },
          { date: "2026-12-02", available: 2 },
          { date: "2026-12-03", available: 0 },
        ],
      },
      "job-1",
    );
    expect(xml).toContain('HotelCode="H&quot;1"');
    expect(xml).toContain('InvTypeCode="R&amp;1"');
    expect(xml.match(/<AvailStatusMessage /g)).toHaveLength(2);
    const rates = bookingRatesXml(
      {
        kind: "rates.publish",
        hotelId: "H",
        externalRoomId: "R",
        externalRateId: "P",
        currency: "CRC",
        minorUnitScale: 2,
        from: "2026-12-01",
        nights: [
          { date: "2026-12-01", amountMinor: "4500000", includedOccupancy: 2 },
          { date: "2026-12-02", amountMinor: null, includedOccupancy: 2 },
        ],
      },
      "job-2",
    );
    expect(rates).toContain('AmountAfterTax="45000.00"');
    expect(rates.match(/<RateAmountMessage>/g)).toHaveLength(1); // unpriced night not sent
  });

  it("maps a reservation and rejects an unreadable one", () => {
    const base = {
      reservation_id: "BK-1",
      status: "new",
      last_modified: "2026-11-01T12:00:00Z",
      guest: { first_name: "Ana", last_name: "Ficticia" },
      rooms: [
        {
          room_id: "R",
          arrival_date: "2026-12-01",
          departure_date: "2026-12-03",
          number_of_adults: 2,
        },
      ],
      total_price: { amount: "100.50", currency: "USD" },
    };
    expect(mapBookingReservation(base)).toMatchObject({
      externalReservationId: "BK-1",
      version: Date.parse("2026-11-01T12:00:00Z"),
      totalMinor: "10050",
      guest: { fullName: "Ana Ficticia" },
    });
    expect(mapBookingReservation({ ...base, last_modified: "ayer" })).toBeNull();
    expect(mapBookingReservation({ ...base, status: "unknown" })).toBeNull();
    expect(mapBookingMessage({ sender: { participant_type: "PROPERTY" } })).toBe("skip");
  });

  it("message send: a 200 without an id is unknown (reconcile), never success", async () => {
    const fetchImpl: FetchLike = async () => ({
      status: 200,
      text: async () => "{}",
      headers: { get: () => null },
    });
    const connector = createOtaConnector(
      readOtaRuntime("booking", {
        POSADA_BOOKING_MODE: "fake",
        POSADA_BOOKING_ENDPOINT: "http://127.0.0.1:1",
      }),
      { fetch: fetchImpl },
    )!;
    const job = {
      kind: "message.send",
      normalized: {
        messageId: "m",
        hotelId: "H",
        conversationId: "c",
        externalReservationId: null,
        body: "hola",
      },
    } as unknown as DispatchedJob;
    const ctx = { jobId: "j", leaseExpiresAt: new Date(Date.now() + 60_000) } as HandlerContext;
    await expect(connector.adapter.deliver(job, ctx)).resolves.toEqual({
      kind: "unknown",
      code: "provider_response_unrecognized",
    });
    await expect(
      connector.adapter.deliver({ ...job, normalized: { body: "" } } as DispatchedJob, ctx),
    ).resolves.toEqual({ kind: "terminal", code: "payload_invalid" });
  });
});

describe("Expedia mapping (ASSUMED shapes)", () => {
  it("maps statuses and rejects unknown ones", () => {
    const base = {
      id: "E1",
      status: "BOOKED",
      lastUpdatedDateTime: "2026-11-02T09:00:00Z",
      primaryGuest: { firstName: "Mateo", lastName: "Ficticio" },
      checkInDate: "2026-12-01",
      checkOutDate: "2026-12-02",
      roomTypeId: "R",
      adultCount: 1,
    };
    expect(mapExpediaReservation(base)?.status).toBe("new");
    expect(mapExpediaReservation({ ...base, status: "CANCELLED" })?.status).toBe("cancelled");
    expect(mapExpediaReservation({ ...base, status: "PENDING" })).toBeNull();
  });
});
