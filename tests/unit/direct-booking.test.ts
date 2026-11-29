import { afterEach, expect, it, vi } from "vitest";
import { parseLocalDate } from "@/contracts/dates";
import {
  bookingClientIp,
  turnstileSettings,
  verifyTurnstile,
} from "@/modules/direct-booking/abuse";
import { guestSchema, parseSearch } from "@/modules/direct-booking/contracts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("accepts only real local dates, bounded stays and integer room and guest counts", () => {
  const today = parseLocalDate("2026-11-27");
  const limits = { max_rooms: 2, max_nights: 3 };
  const valid = { arrival: today, departure: "2026-11-30", rooms: "2", adults: "1", children: "0" };
  expect(parseSearch(valid, limits, today)).toMatchObject({ rooms: 2, adults: 1, children: 0 });
  for (const invalid of [
    { rooms: "1.5" },
    { rooms: "3" },
    { adults: "0" },
    { children: "01e1" },
    { arrival: "2026-11-26" },
    { departure: "2026-11-31" },
    { departure: "2026-12-01" },
    { departure: today },
    { arrival: "2030-01-01", departure: "2030-01-02" },
  ])
    expect(parseSearch({ ...valid, ...invalid }, limits, today)).toBeNull();
});

it("requires processing consent and preserves the separate marketing choice", () => {
  const guest = {
    name: " Prueba Web ",
    email: " Guest@Example.Test ",
    phone: "+506 0000-0001",
    country: "CR",
    notes: "",
    privacy: true,
    marketing: false,
  };
  expect(guestSchema.parse(guest)).toMatchObject({
    name: "Prueba Web",
    email: "guest@example.test",
    marketing: false,
  });
  expect(guestSchema.safeParse({ ...guest, privacy: false }).success).toBe(false);
  expect(guestSchema.safeParse({ ...guest, phone: "+  -  " }).success).toBe(false);
});

it("uses only a single address from the configured trusted header", () => {
  const headers = new Headers({
    "x-forwarded-for": "192.0.2.1",
    "x-nf-client-connection-ip": "2001:db8::8",
    "x-booking-ip": "192.0.2.8",
  });
  expect(bookingClientIp(headers, {})).toBeNull();
  expect(bookingClientIp(headers, { NETLIFY: "true" })).toBe("2001:db8::8");
  const config = { POSADA_DIRECT_BOOKING_IP_HEADER: "x-booking-ip" };
  expect(bookingClientIp(headers, config)).toBe("192.0.2.8");
  headers.set("x-booking-ip", "192.0.2.8, 192.0.2.9");
  expect(bookingClientIp(headers, config)).toBeNull();
});

it("keeps Turnstile optional and checks action, hostname and verification outcome", async () => {
  expect(turnstileSettings({ POSADA_DIRECT_BOOKING_TURNSTILE_SITE_KEY: "test" })).toBeNull();
  vi.stubEnv("POSADA_DIRECT_BOOKING_TURNSTILE_SITE_KEY", "test");
  vi.stubEnv("POSADA_DIRECT_BOOKING_TURNSTILE_SECRET", "fictional");
  vi.stubEnv("POSADA_DIRECT_BOOKING_TURNSTILE_HOSTNAME", "hotel.example");
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      Response.json({ success: true, action: "booking", hostname: "hotel.example" }),
    );
  vi.stubGlobal("fetch", fetchMock);
  expect(await verifyTurnstile(null, null, "offer-1")).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await verifyTurnstile("test-token", "192.0.2.8", "offer-1")).toBe(true);
  const body = fetchMock.mock.calls[0]?.[1].body as URLSearchParams;
  expect(body.get("idempotency_key")).toMatch(/^[0-9a-f-]{36}$/);
  expect(body.get("remoteip")).toBe("192.0.2.8");
  fetchMock.mockResolvedValue(
    Response.json({ success: true, action: "other", hostname: "hotel.example" }),
  );
  expect(await verifyTurnstile("test-token", null, "offer-2")).toBe(false);
  expect(fetchMock.mock.calls[1]?.[1].body.get("idempotency_key")).not.toBe(
    body.get("idempotency_key"),
  );
  fetchMock.mockRejectedValue(new Error("test network failure"));
  expect(await verifyTurnstile("test-token", null, "offer-1")).toBe(false);
});
