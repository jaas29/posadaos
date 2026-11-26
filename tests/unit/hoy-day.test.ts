import { describe, expect, it } from "vitest";
import type { LocalDate } from "@/contracts/dates";
import type { CalendarEntry, CalendarView } from "@/contracts/reservations";
import {
  buildDay,
  daySummary,
  formatStayRange,
  type RoomReadiness,
} from "@/app/(staff)/hoy/_lib/day";

const d = (s: string) => s as LocalDate;
const TODAY = d("2026-11-05");

function entry(over: Partial<CalendarEntry> & { id: string }): CalendarEntry {
  const arrival = over.stayArrival ?? TODAY;
  const departure = over.stayDeparture ?? d("2026-11-07");
  return {
    stayItemId: over.id,
    reservationId: `res-${over.id}`,
    code: over.id,
    status: "confirmed",
    guestName: `Huésped ${over.id}`,
    roomTypeId: "t1",
    roomId: null,
    adults: 2,
    children: 0,
    arrival,
    departure,
    stayArrival: arrival,
    stayDeparture: departure,
    ...over,
  };
}

function view(entries: CalendarEntry[]): CalendarView {
  return {
    range: { from: d("2026-11-04"), to: d("2026-11-06") },
    nights: [],
    roomTypes: [
      {
        id: "t1",
        code: "EST",
        name: "Estándar",
        maxOccupancy: 2,
        availability: {},
        rooms: [
          { id: "r1", code: "101", name: "101" },
          { id: "r2", code: "102", name: "102" },
          { id: "r3", code: "103", name: "103" },
          { id: "r4", code: "104", name: "104" },
        ],
      },
    ],
    entries,
  } as CalendarView;
}

const ready = (pairs: [string, RoomReadiness][]) => new Map(pairs);

describe("buildDay", () => {
  it("separates arrivals, departures and in-house guests", () => {
    const day = buildDay(
      view([
        entry({ id: "llega", roomId: "r1" }),
        entry({ id: "entro", roomId: "r2", status: "in_house" }),
        entry({
          id: "sale",
          roomId: "r3",
          status: "in_house",
          stayArrival: d("2026-11-03"),
          stayDeparture: TODAY,
        }),
        entry({
          id: "salio",
          status: "checked_out",
          stayArrival: d("2026-11-03"),
          stayDeparture: TODAY,
        }),
      ]),
      TODAY,
      ready([]),
    );
    expect(day.arrivals.map((r) => [r.code, r.done])).toEqual([
      ["llega", false],
      ["entro", true],
    ]);
    expect(day.departures.map((r) => [r.code, r.done])).toEqual([
      ["sale", false],
      ["salio", true],
    ]);
    expect(day.inHouse.map((r) => r.code)).toEqual(["entro", "sale"]);
  });

  it("does not count a stay leaving today as occupied tonight", () => {
    const day = buildDay(
      view([
        entry({
          id: "sale",
          roomId: "r3",
          status: "in_house",
          stayArrival: d("2026-11-03"),
          stayDeparture: TODAY,
        }),
        entry({ id: "llega", roomId: "r1" }),
      ]),
      TODAY,
      ready([]),
    );
    expect(day.occupiedTonight).toBe(1);
    expect(day.totalRooms).toBe(4);
  });

  it("puts dirty rooms receiving guests first and never treats unknown as dirty", () => {
    const day = buildDay(
      view([entry({ id: "llega", roomId: "r2" })]),
      TODAY,
      ready([
        ["r1", "dirty"],
        ["r2", "dirty"],
        ["r3", "unknown"],
        ["r4", "clean"],
      ]),
    );
    expect(day.toClean.map((r) => r.code)).toEqual(["102", "101"]);
    expect(day.rooms.find((r) => r.code === "103")?.state).toBe("unknown");
    expect(day.rooms.find((r) => r.code === "104")?.state).toBe("ready");
  });

  it("shows an occupied room as occupied, and out of service above everything", () => {
    const day = buildDay(
      view([entry({ id: "dentro", roomId: "r1", status: "in_house" })]),
      TODAY,
      ready([
        ["r1", "dirty"],
        ["r2", "out_of_service"],
      ]),
    );
    expect(day.rooms.find((r) => r.code === "101")?.state).toBe("occupied");
    expect(day.rooms.find((r) => r.code === "102")?.state).toBe("out_of_service");
    expect(day.toClean).toEqual([]);
  });

  it("ignores cancelled-like statuses for arrivals and keeps one row per stay item", () => {
    const day = buildDay(
      view([
        entry({
          id: "mueve",
          roomId: "r1",
          arrival: d("2026-11-04"),
          departure: TODAY,
          stayArrival: d("2026-11-04"),
          stayDeparture: d("2026-11-07"),
          status: "in_house",
        }),
        entry({
          id: "mueve",
          roomId: "r2",
          arrival: TODAY,
          departure: d("2026-11-07"),
          stayArrival: d("2026-11-04"),
          stayDeparture: d("2026-11-07"),
          status: "in_house",
        }),
      ]),
      TODAY,
      ready([]),
    );
    expect(day.inHouse).toHaveLength(1);
    expect(day.inHouse[0]?.roomCode).toBe("102");
  });
});

describe("daySummary", () => {
  it("names the first room to clean and the money owed", () => {
    const day = buildDay(
      view([entry({ id: "llega", roomId: "r2" })]),
      TODAY,
      ready([["r2", "dirty"]]),
    );
    expect(daySummary(day, "$180.00")).toBe(
      "Falta 1 habitación por limpiar para las llegadas de hoy. Empiece por 102. Hay $180.00 por cobrar.",
    );
  });

  it("says when nothing is left to register", () => {
    expect(daySummary(buildDay(view([]), TODAY, ready([])), null)).toBe(
      "No quedan entradas ni salidas por registrar hoy.",
    );
  });
});

describe("formatStayRange", () => {
  it("shortens a range inside one month and keeps both months across two", () => {
    expect(formatStayRange(d("2026-11-05"), d("2026-11-08"))).toBe("5 → 8 nov");
    expect(formatStayRange(d("2026-11-30"), d("2026-12-02"))).toBe("30 nov → 2 dic");
  });
});

describe("audit A room move regression", () => {
  it.each([false, true])(
    "uses the half-open current segment regardless of input order (%s)",
    (reverse) => {
      const segments = [
        entry({
          id: "move",
          status: "in_house",
          roomId: "r1",
          arrival: d("2026-11-03"),
          departure: TODAY,
          stayArrival: d("2026-11-03"),
          stayDeparture: d("2026-11-07"),
        }),
        entry({
          id: "move",
          status: "in_house",
          roomId: "r2",
          arrival: TODAY,
          departure: d("2026-11-07"),
          stayArrival: d("2026-11-03"),
          stayDeparture: d("2026-11-07"),
        }),
      ];
      if (reverse) segments.reverse();
      const current = buildDay(
        view(segments),
        TODAY,
        ready([
          ["r1", "clean"],
          ["r2", "clean"],
        ]),
      );
      expect(current.inHouse[0]?.roomCode).toBe("102");
      expect(current.rooms.find((r) => r.code === "101")?.state).toBe("ready");
      expect(current.occupiedTonight).toBe(1);
      const checkout = buildDay(view(segments), d("2026-11-07"), ready([]));
      expect(checkout.departures[0]?.roomCode).toBe("102");
      expect(checkout.occupiedTonight).toBe(0);
    },
  );
});
