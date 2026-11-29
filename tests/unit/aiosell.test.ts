import { describe, expect, it, vi } from "vitest";
import { buildAiosellUpdates } from "@/modules/channels/aiosell/adapter";
import { createAiosellClient } from "@/modules/channels/aiosell/client";
import {
  AIOSELL_BASE_URL,
  aiosellBasic,
  readAiosellConfig,
  verifyAiosellAuth,
} from "@/modules/channels/aiosell/config";
import { normalizeAiosellBooking } from "@/modules/channels/aiosell/inbound";
import type { FetchLike } from "@/modules/channels/ota/http";
import { AIOSELL_TEST_ENV, aiosellCancel, aiosellFixture } from "../fixtures/aiosell";

const from = "2030-01-01";
const tomorrow = "2030-01-02";
const base = { hotelId: "sandbox-pms", externalRoomId: "suite", from };
const withPlan = { ...base, externalRateId: "suite-d-cp" };

describe("Aiosell sandbox wire contract", () => {
  it("compresses matching inventory dates and emits only changed dates for deltas", () => {
    const job = {
      ...base,
      kind: "inventory.publish" as const,
      nights: [
        { date: from, available: 2 },
        { date: tomorrow, available: 2 },
      ],
    };
    expect(buildAiosellUpdates(job)).toEqual({
      kind: "inventory",
      updates: [
        { startDate: from, endDate: tomorrow, rooms: [{ roomCode: "suite", available: 2 }] },
      ],
    });
    const prior = {
      ...job,
      nights: [
        { date: from, available: 2 },
        { date: tomorrow, available: 1 },
      ],
    };
    expect(buildAiosellUpdates(job, prior).updates).toEqual([
      { startDate: tomorrow, endDate: tomorrow, rooms: [{ roomCode: "suite", available: 2 }] },
    ]);
  });

  it("sends major-unit decimals and uses the external rate code for the mapped occupancy", () => {
    expect(
      buildAiosellUpdates({
        ...withPlan,
        kind: "rates.publish",
        currency: "INR",
        minorUnitScale: 2,
        nights: [
          { date: from, amountMinor: "184725", includedOccupancy: 2 },
          { date: tomorrow, amountMinor: null, includedOccupancy: 2 },
        ],
      }),
    ).toEqual({
      kind: "rates",
      updates: [
        {
          startDate: from,
          endDate: from,
          rates: [{ roomCode: "suite", rateplanCode: "suite-d-cp", rate: 1847.25 }],
        },
      ],
    });
  });

  it("maps restrictions and clears nullable limits", () => {
    expect(
      buildAiosellUpdates({
        ...withPlan,
        kind: "restrictions.publish",
        nights: [
          {
            date: from,
            closed: true,
            minStay: null,
            maxStay: null,
            closedToArrival: true,
            closedToDeparture: false,
          },
        ],
      }),
    ).toEqual({
      kind: "restrictions",
      updates: [
        {
          startDate: from,
          endDate: from,
          rates: [
            {
              roomCode: "suite",
              rateplanCode: "suite-d-cp",
              restrictions: {
                stopSell: true,
                exactStayArrival: null,
                maximumStayArrival: null,
                minimumAdvanceReservation: null,
                minimumStay: 1,
                closeOnArrival: true,
                maximumStay: null,
                maximumAdvanceReservation: null,
                closeOnDeparture: false,
              },
            },
          ],
        },
      ],
    });
  });

  it("uses Basic auth, curated paths, the hotel envelope, and application-level acceptance", async () => {
    const config = readAiosellConfig(AIOSELL_TEST_ENV);
    if (config.state !== "configured") throw new Error("fixture misconfigured");
    const fetch = vi.fn<FetchLike>(
      async () =>
        new Response(JSON.stringify({ success: false, message: "untrusted" }), { status: 200 }),
    );
    const client = createAiosellClient(config, fetch);
    const batch = buildAiosellUpdates({
      ...withPlan,
      kind: "restrictions.publish",
      nights: [
        {
          date: from,
          closed: false,
          minStay: 2,
          maxStay: null,
          closedToArrival: false,
          closedToDeparture: false,
        },
      ],
    });
    const result = await client.push(batch);
    expect(result).toEqual({
      outcome: { kind: "terminal", code: "aiosell_update_rejected" },
      status: 200,
    });
    expect(fetch).toHaveBeenCalledWith(
      AIOSELL_BASE_URL + "/update-rates/sample-pms",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: aiosellBasic(AIOSELL_TEST_ENV.POSADA_AIOSELL_BASIC_AUTH),
        }),
      }),
    );
    expect(JSON.parse(fetch.mock.calls[0]![1].body!)).toEqual({
      hotelCode: "sandbox-pms",
      toChannels: ["agoda"],
      updates: batch.updates,
    });
  });

  it.each([
    { POSADA_AIOSELL_MODE: "live" },
    { POSADA_DEMO_MODE: "1" },
    { POSADA_AIOSELL_HOTEL_CODE: "hotel-live" },
    { POSADA_AIOSELL_BASIC_AUTH: "no-separator" },
    { POSADA_AIOSELL_BASE_URL: "http://127.0.0.1/api/v2/cm" },
    { POSADA_AIOSELL_BASE_URL: "https://live.aiosell.com.evil.example/api/v2/cm" },
    { POSADA_AIOSELL_BASE_URL: "https://live.aiosell.com/api/v2/cm?other" },
    { POSADA_AIOSELL_BASE_URL: "https://live.aiosell.com/api/v2/cm/other" },
  ])("fails closed for unsupported runtime %o", (env) => {
    expect(readAiosellConfig({ ...AIOSELL_TEST_ENV, ...env }).state).toBe("unconfigured");
  });

  it("validates callback Basic auth separately from the outbound credentials", () => {
    const key = AIOSELL_TEST_ENV.POSADA_AIOSELL_WEBHOOK_SECRET;
    expect(verifyAiosellAuth(aiosellBasic(key), key)).toBe(true);
    expect(verifyAiosellAuth(null, key)).toBe(false);
    expect(verifyAiosellAuth(aiosellBasic(AIOSELL_TEST_ENV.POSADA_AIOSELL_BASIC_AUTH), key)).toBe(
      false,
    );
    expect(
      readAiosellConfig({ ...AIOSELL_TEST_ENV, POSADA_AIOSELL_WEBHOOK_SECRET: "bad" }),
    ).toMatchObject({ state: "configured", webhookSecret: null });
  });

  it("scopes booking IDs by OTA, retains the itinerary and strips guest and card data", () => {
    const payload = aiosellFixture("book", "OTA-123", from, tomorrow);
    const booking = normalizeAiosellBooking(payload);
    expect(booking).toMatchObject({
      origin: "booking",
      otaReservationCode: "OTA-123",
      cmBookingId: "ITINERARIO-FICTICIO",
      currency: "INR",
      totalMinor: "120400",
      reportedNightlyRates: [[{ date: from, amountMinor: "53750" }]],
    });
    expect(JSON.stringify(booking)).not.toMatch(
      /FICTIONAL-SENTINEL|fictional@example.test|Solicitud ficticia/,
    );
    expect(normalizeAiosellBooking(aiosellCancel("OTA-123"))?.externalReservationId).toBe(
      booking?.externalReservationId,
    );
    expect(
      normalizeAiosellBooking({ ...payload, channel: "Expedia" })?.externalReservationId,
    ).not.toBe(booking?.externalReservationId);
    expect(normalizeAiosellBooking({ ...payload, hotelCode: "another-property" })).toBeNull();
    expect(normalizeAiosellBooking({ ...payload, checkout: "2030-02-31" })).toBeNull();
  });
});
