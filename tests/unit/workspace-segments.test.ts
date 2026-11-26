import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CalendarEntry, CalendarView } from "@/contracts/reservations";
import { CalendarGrid, segmentRole, StayList } from "@/app/(staff)/calendario/calendar-grid";
import { buildRangeListing } from "@/app/(staff)/reservas/_lib/listing";
import { roomLookup, SegmentList } from "@/app/(staff)/reservas/_lib/segment-list";
import {
  buildSegments,
  currentSegments,
  removeSegment,
  splitLastSegment,
} from "@/app/(staff)/reservas/_lib/segments";
import { describeChanges, draftFromItem } from "@/app/(staff)/reservas/_lib/stay-items";
import { d, FIXTURE_RESERVATION } from "./fixtures/reservation-service.fixture";

const stay = { arrival: d("2026-12-01"), departure: d("2026-12-05") };
const item = FIXTURE_RESERVATION.items[0]!;

describe("assignment segments", () => {
  it("falls back to the P01 single assignment when segments are absent", () => {
    expect(currentSegments(item)).toEqual([{ roomId: null, ...stay }]);
    expect(
      currentSegments({ ...item, assignedRoom: { id: "r1", code: "101", name: "Estándar 101" } }),
    ).toEqual([{ roomId: "r1", ...stay }]);
    const moved = [
      { roomId: "r2", arrival: d("2026-12-03"), departure: d("2026-12-05") },
      { roomId: "r1", arrival: d("2026-12-01"), departure: d("2026-12-03") },
    ];
    expect(currentSegments({ ...item, assignments: moved }).map((s) => s.roomId)).toEqual([
      "r1",
      "r2",
    ]);
  });

  it("builds a contiguous partition and merges adjacent segments in the same room", () => {
    expect(
      buildSegments(stay, [
        { roomId: "r1", departure: "2026-12-02" },
        { roomId: "r1", departure: "2026-12-03" },
        { roomId: "", departure: "ignored-for-last" },
      ]),
    ).toEqual({
      ok: true,
      segments: [
        { roomId: "r1", arrival: "2026-12-01", departure: "2026-12-03" },
        { roomId: null, arrival: "2026-12-03", departure: "2026-12-05" },
      ],
    });
    expect(
      buildSegments(stay, [
        { roomId: "r1", departure: "2026-12-05" },
        { roomId: "r2", departure: "2026-12-05" },
      ]),
    ).toMatchObject({ ok: false, index: 0 });
  });

  it("splits and removes segments through visible controls", () => {
    const one = [{ roomId: "r1", departure: "2026-12-05" }];
    const split = splitLastSegment(stay, one);
    expect(split).toEqual([
      { roomId: "r1", departure: "2026-12-03" },
      { roomId: "", departure: "2026-12-05" },
    ]);
    expect(removeSegment(split, 1)).toEqual([{ roomId: "r1", departure: "2026-12-05" }]);
    expect(splitLastSegment({ arrival: d("2026-12-01"), departure: d("2026-12-02") }, one)).toBe(
      one,
    );
  });

  it("renders room-move segments with dates", () => {
    const html = renderToStaticMarkup(
      createElement(SegmentList, {
        itemId: item.id,
        segments: [
          { roomId: "r1", arrival: d("2026-12-01"), departure: d("2026-12-03") },
          { roomId: "r2", arrival: d("2026-12-03"), departure: d("2026-12-05") },
        ],
        rooms: roomLookup([
          {
            rooms: [
              { id: "r1", code: "101", name: "Estándar 101" },
              { id: "r2", code: "102", name: "Estándar 102" },
            ],
          },
        ]),
      }),
    );
    expect(html).toContain('data-room="101"');
    expect(html).toContain('data-room="102"');
    expect(html).toContain("Incluye cambio de habitación");
    expect(html).toContain("(2 noches)");
  });
});

describe("change summary", () => {
  it("lists date, occupancy, added and removed items before commit", () => {
    const drafts = [
      { ...draftFromItem(item), departure: "2026-12-06", adults: "1" },
      {
        id: "",
        roomTypeId: "t2",
        roomId: "",
        arrival: "2026-12-01",
        departure: "2026-12-02",
        adults: "2",
        children: "0",
        ratePlanId: "",
        acceptedTotalMinor: "",
        acceptedRatePlanRevision: "",
        acceptedPriceAcknowledged: "" as const,
      },
    ];
    const summary = describeChanges(FIXTURE_RESERVATION.items, drafts, () => "Cabina Familiar");
    expect(summary.removed).toBe(0);
    expect(summary.lines.join("\n")).toMatch(/Habitación 1: fechas .* → .*\(5 noches\)/);
    expect(summary.lines.join("\n")).toContain("huéspedes 2+0 → 1+0");
    expect(summary.lines.join("\n")).toContain("Habitación 2: nueva, Cabina Familiar");

    const removal = describeChanges(FIXTURE_RESERVATION.items, [drafts[1]!], () => "X");
    expect(removal.removed).toBe(1);
    expect(removal.lines[0]).toContain("Su historial se conserva");
    expect(
      describeChanges(FIXTURE_RESERVATION.items, [draftFromItem(item)], () => "").changed,
    ).toBe(false);
  });
});

const entry = (overrides: Partial<CalendarEntry>): CalendarEntry => ({
  stayItemId: "s1",
  reservationId: "res1",
  code: "R-000010",
  status: "confirmed",
  guestName: "Persona Ficticia",
  roomTypeId: "t1",
  roomId: null,
  arrival: d("2026-12-01"),
  departure: d("2026-12-05"),
  stayArrival: d("2026-12-01"),
  stayDeparture: d("2026-12-05"),
  adults: 2,
  children: 0,
  ...overrides,
});

const nights = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map(d);
const view = (entries: CalendarEntry[]): CalendarView => ({
  range: { from: d("2026-12-01"), to: d("2026-12-05") },
  nights,
  roomTypes: [
    {
      id: "t1",
      code: "STD",
      name: "Habitación Estándar",
      maxOccupancy: 2,
      rooms: [
        { id: "r1", code: "101", name: "Estándar 101" },
        { id: "r2", code: "102", name: "Estándar 102" },
      ],
      availability: Object.fromEntries(nights.map((n) => [n, 1])) as Record<
        (typeof nights)[number],
        number
      >,
    },
  ],
  entries,
});

describe("calendar rendering (fixture data)", () => {
  const moveEntries = [
    entry({ roomId: "r1", departure: d("2026-12-03") }),
    entry({ roomId: "r2", arrival: d("2026-12-03") }),
    entry({ stayItemId: "s2", reservationId: "res2", code: "R-000011", status: "pending" }),
  ];

  it("marks room-move segments and keeps unassigned stays visible", () => {
    expect(segmentRole(moveEntries[0]!)).toBe("first");
    expect(segmentRole(moveEntries[1]!)).toBe("last");
    const html = renderToStaticMarkup(
      createElement(CalendarGrid, {
        view: view(moveEntries),
        entries: moveEntries,
        today: d("2026-12-01"),
      }),
    );
    expect(html).toMatch(/data-testid="room-row-101".*data-segment="first"/s);
    expect(html).toMatch(/data-testid="room-row-102".*data-segment="last"/s);
    expect(html).toMatch(/data-testid="unassigned-STD".*R-000011/s);
    expect(html).toContain("cambio de habitación");
    expect(html).toContain('data-status="pending"');
  });

  it("lists stays with visible assign/move/open controls, unassigned first", () => {
    const html = renderToStaticMarkup(
      createElement(StayList, { view: view(moveEntries), entries: moveEntries, canManage: true }),
    );
    expect(html.indexOf("R-000011")).toBeLessThan(html.indexOf("R-000010"));
    expect(html).toContain('href="/reservas/res2/asignar?item=s2"');
    expect(html).toContain("Asignar");
    expect(html).toContain("Mover");
    const readOnly = renderToStaticMarkup(
      createElement(StayList, { view: view(moveEntries), entries: moveEntries, canManage: false }),
    );
    expect(readOnly).not.toContain("/asignar");
  });

  it("groups calendar segments back into reservation rows for the range listing", () => {
    const rows = buildRangeListing(view(moveEntries));
    expect(rows.map((r) => r.code)).toEqual(["R-000010", "R-000011"]);
    expect(rows[0]!.items[0]!.segments.map((s) => s.roomId)).toEqual(["r1", "r2"]);
    expect(buildRangeListing(view(moveEntries), "pending").map((r) => r.code)).toEqual([
      "R-000011",
    ]);
  });
});
