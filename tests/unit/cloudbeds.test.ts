import { describe, expect, it, vi } from "vitest";
import type { CalendarRoomType } from "@/contracts/reservations";
import {
  CloudbedsError,
  fetchReservations,
  mirrorToEntries,
  readCloudbedsConfig,
  toMirrorRows,
} from "@/modules/cloudbeds";
import type { StoredMirrorRow } from "@/modules/cloudbeds";

const reservation = (id: string, over: Record<string, unknown> = {}) => ({
  reservationID: id,
  dateModified: "2026-11-05 10:00:00",
  status: "confirmed",
  guestName: "Huésped Ficticio",
  startDate: "2026-11-06",
  endDate: "2026-11-08",
  adults: "2",
  children: "1",
  balance: "45.5",
  sourceName: "Booking.com",
  ...over,
});
const page = (data: unknown[], total = data.length) =>
  new Response(JSON.stringify({ success: true, data, count: data.length, total }));
const options = {
  baseUrl: "http://127.0.0.1:1/api/v1.3",
  apiKey: "key",
  modifiedFrom: null,
  checkOutFrom: "2026-11-05",
};

describe("readCloudbedsConfig", () => {
  it("is off by default, even with a key present", () => {
    expect(readCloudbedsConfig({ POSADA_CLOUDBEDS_API_KEY: "k" }).state).toBe("off");
  });

  it("only uses the test mode against this computer", () => {
    const env = { POSADA_CLOUDBEDS_MODE: "fake", POSADA_CLOUDBEDS_API_KEY: "k" };
    expect(
      readCloudbedsConfig({
        ...env,
        POSADA_CLOUDBEDS_BASE_URL: "https://api.cloudbeds.com/api/v1.3",
      }).state,
    ).toBe("misconfigured");
    expect(
      readCloudbedsConfig({ ...env, POSADA_CLOUDBEDS_BASE_URL: "http://127.0.0.1:3199/api/v1.3" })
        .state,
    ).toBe("ready");
  });

  it("needs a key for live mode", () => {
    expect(readCloudbedsConfig({ POSADA_CLOUDBEDS_MODE: "live" }).state).toBe("misconfigured");
  });
});

describe("fetchReservations", () => {
  it("sends the key, reads every page and waits between requests", async () => {
    const full = Array.from({ length: 100 }, (_, i) => reservation(`A${i}`));
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page(full, 101))
      .mockResolvedValueOnce(page([reservation("B")], 101));
    const sleep = vi.fn(async () => undefined);
    const result = await fetchReservations({ ...options, fetchImpl, sleep });
    expect(result.reservations).toHaveLength(101);
    expect(result.requests).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(1000);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toContain("checkOutFrom=2026-11-05");
    expect(String(url)).not.toContain("key");
    expect(init?.headers).toMatchObject({ "x-api-key": "key" });
  });

  it("asks only for changes after the first sync", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(page([]));
    await fetchReservations({
      ...options,
      modifiedFrom: new Date("2026-11-01T00:00:00Z"),
      fetchImpl,
    });
    const url = String(fetchImpl.mock.calls[0]![0]);
    expect(url).toContain("modifiedFrom=2026-11-01");
    expect(url).not.toContain("checkOutFrom");
  });

  it.each([
    [429, "rate_limited"],
    [401, "rejected_key"],
    [403, "rejected_key"],
    [500, "provider_error"],
  ])("stops at HTTP %i without retrying", async (status, code) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status }));
    await expect(fetchReservations({ ...options, fetchImpl })).rejects.toMatchObject({ code });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects an unexpected response instead of guessing", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ success: true, data: [{ reservationID: "x" }] })),
      );
    await expect(fetchReservations({ ...options, fetchImpl })).rejects.toBeInstanceOf(
      CloudbedsError,
    );
  });
});

describe("toMirrorRows", () => {
  it("makes one row per room and keeps the balance on the first only", () => {
    const rows = toMirrorRows(
      reservation("R", {
        adults: 2,
        children: 1,
        rooms: [
          {
            subReservationID: "s1",
            roomName: "101",
            roomTypeName: "Estándar",
            adults: 1,
            children: 0,
            roomCheckIn: "2026-11-06",
            roomCheckOut: "2026-11-07",
            roomStatus: "not_checked_in",
          },
          {
            subReservationID: "s2",
            roomName: null,
            roomTypeName: "Suite",
            adults: 2,
            children: 0,
            roomCheckIn: "2026-11-06",
            roomCheckOut: "2026-11-08",
            roomStatus: "cancelled",
          },
        ],
      }) as never,
      "USD",
    );
    expect(rows.map((r) => r.balance_minor)).toEqual(["4550", "4550"]);
    expect(rows[0]).toMatchObject({ room_name: "101", departure: "2026-11-07", adults: 1 });
    expect(rows[1]).toMatchObject({ room_name: null, room_canceled: true });
  });

  it("works without a room list and reads a zoneless date as UTC", () => {
    const [row] = toMirrorRows(reservation("R", { adults: 2, children: 1 }) as never);
    expect(row).toMatchObject({ sub_reservation_id: "", adults: 2, children: 1 });
    expect(row?.date_modified).toBe("2026-11-05T10:00:00.000Z");
  });
});

describe("mirrorToEntries", () => {
  const types = [
    { id: "t1", name: "Estándar", rooms: [{ id: "r1", code: "101", name: "Estándar 101" }] },
  ] as unknown as CalendarRoomType[];
  const row = (over: Partial<StoredMirrorRow>): StoredMirrorRow => ({
    cloudbeds_id: "R",
    sub_reservation_id: "",
    guest_name: "G",
    status: "confirmed",
    arrival: "2026-11-06",
    departure: "2026-11-08",
    adults: 2,
    children: 0,
    room_type_name: null,
    room_name: null,
    room_canceled: false,
    source_name: null,
    balance_minor: "0",
    balance_currency: "USD",
    date_modified: "2026-11-05T10:00:00Z",
    ...over,
  });

  it("matches rooms by code or name, and keeps Cloudbeds' name when nothing matches", () => {
    expect(mirrorToEntries([row({ room_name: " 101 " })], types)[0]?.roomId).toBe("r1");
    expect(mirrorToEntries([row({ room_name: "estándar 101" })], types)[0]?.roomId).toBe("r1");
    const other = mirrorToEntries([row({ room_name: "VILLA 9" })], types)[0];
    expect(other).toMatchObject({
      roomId: null,
      externalRoomLabel: "VILLA 9",
      externalSource: "cloudbeds",
    });
  });

  it("maps statuses and leaves out cancelled, no-show and cancelled rooms", () => {
    expect(mirrorToEntries([row({ status: "checked_in" })], types)[0]?.status).toBe("in_house");
    expect(mirrorToEntries([row({ status: "canceled" })], types)).toEqual([]);
    expect(mirrorToEntries([row({ status: "no_show" })], types)).toEqual([]);
    expect(mirrorToEntries([row({ room_canceled: true })], types)).toEqual([]);
  });
});
