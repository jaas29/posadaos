// Independently checked numbers: every expected value below is computed by hand in the
// comments from the fixture, not by running the implementation. See docs/REPORTS.md.
import { describe, expect, it } from "vitest";
import type { LocalDate } from "@/contracts/dates";
import {
  computeReport,
  csvCell,
  divRoundHalfAway,
  exportCsv,
  formatPercent,
  minorToDecimalString,
  parseReportQuery,
  defaultReportQuery,
  reportFactsSchema,
  type ReportFacts,
} from "@/modules/reporting";

const d = (v: string) => v as LocalDate;

// Range: nights 03-01, 03-02, 03-03, 03-04 (to = 03-05 exclusive). Operational date 03-02.
// Rooms: R1, R2 (type A), R3, R4 (type B) active; R5 inactive.
function fixture(): ReportFacts {
  const res = (
    id: string,
    status: ReportFacts["reservations"][number]["status"],
    source: ReportFacts["reservations"][number]["source"],
    currency = "USD",
    cancellation: ReportFacts["reservations"][number]["cancellation"] = null,
  ) => ({
    id,
    code: `R-${id}`,
    status,
    source,
    currency,
    created_on: d("2026-02-01"),
    hold_expired: false,
    cancellation,
  });
  const item = (
    id: string,
    reservation_id: string,
    arrival: string,
    departure: string,
    type = "A",
  ) => ({
    id,
    reservation_id,
    room_type_id: type,
    arrival: d(arrival),
    departure: d(departure),
  });
  const nightly = (pairs: [string, string][]) =>
    pairs.map(([date, room_minor]) => ({ date: d(date), room_minor }));
  const entry = (
    id: string,
    reservation_id: string,
    reservation_status: ReportFacts["reservations"][number]["status"],
    kind: ReportFacts["entries"][number]["kind"],
    amount_minor: string,
    currency: string,
    on: string,
    reversed_kind: ReportFacts["entries"][number]["reversed_kind"] = null,
  ) => ({
    id,
    folio_id: `f-${reservation_id}-${currency}`,
    reservation_id,
    reservation_status,
    kind,
    amount_minor,
    currency,
    occurred_on: d(on),
    reversed_kind,
  });
  return {
    property: {
      id: "p",
      name: "Hotel Ficticio",
      timezone: "America/Costa_Rica",
      today: d("2026-03-02"),
    },
    from: d("2026-03-01"),
    to: d("2026-03-05"),
    on: d("2026-03-02"),
    currencies: [
      { currency: "CRC", minor_unit_scale: 2 },
      { currency: "USD", minor_unit_scale: 2 },
    ],
    room_types: [
      { id: "A", code: "A", name: "Tipo A" },
      { id: "B", code: "B", name: "Tipo B" },
    ],
    rooms: [
      { id: "R1", code: "101", name: "Uno", room_type_id: "A", active: true },
      { id: "R2", code: "102", name: "Dos", room_type_id: "A", active: true },
      { id: "R3", code: "201", name: "Tres", room_type_id: "B", active: true },
      { id: "R4", code: "202", name: "Cuatro", room_type_id: "B", active: true },
      { id: "R5", code: "999", name: "Inactiva", room_type_id: "B", active: false },
    ],
    blocks: [
      // R3 out of service nights 03-02, 03-03.
      {
        id: "B1",
        room_id: "R3",
        arrival: d("2026-03-02"),
        departure: d("2026-03-04"),
        released_on: null,
      },
      // R4 block released on 03-02: still counts for 03-01 only.
      {
        id: "B2",
        room_id: "R4",
        arrival: d("2026-03-01"),
        departure: d("2026-03-03"),
        released_on: d("2026-03-02"),
      },
      // Inactive room: ignored. Block released before it started: ignored.
      {
        id: "B3",
        room_id: "R5",
        arrival: d("2026-03-01"),
        departure: d("2026-03-05"),
        released_on: null,
      },
      {
        id: "B4",
        room_id: "R1",
        arrival: d("2026-03-01"),
        departure: d("2026-03-03"),
        released_on: d("2026-02-25"),
      },
    ],
    reservations: [
      res("A", "confirmed", "direct"),
      res("B", "in_house", "booking_com"),
      res("C", "confirmed", "expedia", "CRC"),
      res("D", "cancelled", "direct", "USD", { on: d("2026-03-01"), kind: "cancel" }),
      res("E", "no_show", "phone"),
      res("F", "checked_out", "walk_in"),
      res("G", "pending", "direct"),
      res("H", "cancelled", "other", "USD", { on: d("2026-03-03"), kind: "hold_expired" }),
      res("I", "confirmed", "direct"),
      res("J", "checked_out", "direct"),
    ],
    stay_items: [
      item("a1", "A", "2026-02-27", "2026-03-03"), // crosses lower boundary
      item("b1", "B", "2026-03-02", "2026-03-06"), // crosses upper boundary
      item("b2", "B", "2026-03-03", "2026-03-05"), // second room, same reservation
      item("c1", "C", "2026-03-03", "2026-03-05", "B"),
      item("d1", "D", "2026-03-01", "2026-03-02", "B"),
      item("e1", "E", "2026-03-02", "2026-03-04", "B"),
      item("f1", "F", "2026-03-01", "2026-03-02"),
      item("g1", "G", "2026-03-04", "2026-03-05"),
      item("h1", "H", "2026-03-04", "2026-03-05"),
      item("i1", "I", "2026-03-05", "2026-03-06"),
      item("j1", "J", "2026-02-28", "2026-03-01"),
    ],
    assignments: [
      { stay_item_id: "a1", room_id: "R1", arrival: d("2026-02-27"), departure: d("2026-03-03") },
      { stay_item_id: "b1", room_id: "R2", arrival: d("2026-03-02"), departure: d("2026-03-06") },
      { stay_item_id: "b2", room_id: "R1", arrival: d("2026-03-03"), departure: d("2026-03-05") },
      { stay_item_id: "c1", room_id: "R4", arrival: d("2026-03-03"), departure: d("2026-03-05") },
      { stay_item_id: "e1", room_id: null, arrival: d("2026-03-02"), departure: d("2026-03-04") },
      { stay_item_id: "f1", room_id: "R2", arrival: d("2026-03-01"), departure: d("2026-03-02") },
    ],
    prices: [
      {
        stay_item_id: "a1",
        currency: "USD",
        nightly: nightly([
          ["2026-02-27", "10000"],
          ["2026-02-28", "10000"],
          ["2026-03-01", "10000"],
          ["2026-03-02", "10000"],
        ]),
      },
      {
        stay_item_id: "b1",
        currency: "USD",
        nightly: nightly([
          ["2026-03-02", "12000"],
          ["2026-03-03", "12000"],
          ["2026-03-04", "15000"],
          ["2026-03-05", "15000"],
        ]),
      },
      {
        stay_item_id: "b2",
        currency: "USD",
        nightly: nightly([
          ["2026-03-03", "9000"],
          ["2026-03-04", "9000"],
        ]),
      },
      {
        stay_item_id: "c1",
        currency: "CRC",
        nightly: nightly([
          ["2026-03-03", "2500000"],
          ["2026-03-04", "2600000"],
        ]),
      },
      // Cancelled stay price must not become revenue.
      { stay_item_id: "d1", currency: "USD", nightly: nightly([["2026-03-01", "50000"]]) },
    ],
    entries: [
      entry("e1", "A", "confirmed", "charge", "40000", "USD", "2026-03-01"),
      entry("e8", "A", "confirmed", "tax", "1300", "USD", "2026-03-01"),
      entry("e2", "A", "confirmed", "payment", "-40000", "USD", "2026-03-02"),
      entry("e3", "B", "in_house", "payment", "-30000", "USD", "2026-03-03"),
      entry("e4", "B", "in_house", "reversal", "30000", "USD", "2026-03-04", "payment"),
      entry("e5", "B", "in_house", "payment", "-25000", "USD", "2026-03-04"),
      entry("e6", "D", "cancelled", "charge", "5000", "USD", "2026-03-01"),
      entry("e7", "B", "in_house", "refund", "2000", "USD", "2026-03-04"),
      entry("e10", "C", "confirmed", "payment", "-1000000", "CRC", "2026-03-03"),
      entry("e11", "C", "confirmed", "refund", "100000", "CRC", "2026-03-04"),
      entry("e12", "C", "confirmed", "reversal", "-100000", "CRC", "2026-03-04", "refund"),
    ],
    balances: [
      {
        reservation_id: "A",
        folios: [{ folio_id: "fa", currency: "USD", balance_minor: "1300", revision: 4 }],
        unreconciled: false,
      },
      {
        reservation_id: "B",
        folios: [
          { folio_id: "fb", currency: "USD", balance_minor: "4000", revision: 6 },
          { folio_id: "fb2", currency: "CRC", balance_minor: "-500", revision: 2 },
        ],
        unreconciled: false,
      },
      {
        reservation_id: "C",
        folios: [{ folio_id: "fc", currency: "CRC", balance_minor: "0", revision: 3 }],
        unreconciled: true,
      },
      {
        reservation_id: "D",
        folios: [{ folio_id: "fd", currency: "USD", balance_minor: "5000", revision: 2 }],
        unreconciled: false,
      },
      { reservation_id: "E", folios: [], unreconciled: true },
      // F: no summary returned at all.
      { reservation_id: "G", folios: [], unreconciled: true },
      { reservation_id: "H", folios: [], unreconciled: true },
    ],
    readiness: [
      { room_id: "R1", readiness: "dirty" },
      { room_id: "R2", readiness: "clean" },
      { room_id: "R3", readiness: "out_of_service" },
      { room_id: "R4", readiness: "unknown" },
    ],
    open_tasks: [
      { kind: "cleaning", status: "open", due_date: d("2026-03-01"), room_id: "R1" },
      { kind: "cleaning", status: "in_progress", due_date: d("2026-03-02"), room_id: "R2" },
      { kind: "maintenance", status: "in_progress", due_date: null, room_id: "R3" },
    ],
  };
}

describe("owner report calculations (hand-checked fixture)", () => {
  const report = computeReport(fixture());

  it("counts available nights from active rooms minus blocked rooms", () => {
    // Active rooms = 4. Blocked: 03-01 {R4}, 03-02 {R3}, 03-03 {R3}, 03-04 {}.
    expect(report.nightly.map((n) => [n.night, n.available, n.blockedRooms])).toEqual([
      ["2026-03-01", 3, 1],
      ["2026-03-02", 3, 1],
      ["2026-03-03", 3, 1],
      ["2026-03-04", 4, 0],
    ]);
    expect(report.occupancy).toEqual({
      activeRooms: 4,
      blockedRoomNights: 3,
      availableRoomNights: 13,
      // 03-01: A,F  03-02: A,B1  03-03: B1,B2,C  03-04: B1,B2,C  → 2+2+3+3
      soldRoomNights: 10,
      // 10 / 13 = 0.769230… → 76.92 %
      occupancyBasisPoints: 7692,
    });
    expect(report.nightly.map((n) => n.sold)).toEqual([2, 2, 3, 3]);
    expect(formatPercent(report.occupancy.occupancyBasisPoints)).toBe("76,92 %");
  });

  it("keeps revenue, ADR and RevPAR per currency without summing currencies", () => {
    // USD: A 03-01+03-02 = 20000; B1 12000+12000+15000 = 39000; B2 9000+9000 = 18000.
    // Total 77000 over 7 priced nights → ADR 11000; RevPAR 77000/13 = 5923.08 → 5923.
    // CRC: 2500000+2600000 = 5100000 over 2 nights → ADR 2550000; RevPAR 392307.69 → 392308.
    expect(report.revenue).toEqual([
      {
        currency: "CRC",
        roomRevenueMinor: "5100000",
        pricedRoomNights: 2,
        adrMinor: "2550000",
        revparMinor: "392308",
      },
      {
        currency: "USD",
        roomRevenueMinor: "77000",
        pricedRoomNights: 7,
        adrMinor: "11000",
        revparMinor: "5923",
      },
    ]);
    expect(report.unpricedRoomNights).toBe(1); // F has no accepted price
    expect(report.pendingRoomNights).toBe(1); // G
  });

  it("attributes reservations, nights and revenue to their source", () => {
    const by = Object.fromEntries(report.sources.map((s) => [s.source, s]));
    expect(by.direct).toMatchObject({
      reservations: 1,
      roomNights: 2,
      cancelled: 1,
      noShow: 0,
      revenue: [{ currency: "USD", amountMinor: "20000" }],
    });
    expect(by.booking_com).toMatchObject({
      reservations: 1,
      roomNights: 5,
      revenue: [{ currency: "USD", amountMinor: "57000" }],
    });
    expect(by.expedia).toMatchObject({
      reservations: 1,
      roomNights: 2,
      revenue: [{ currency: "CRC", amountMinor: "5100000" }],
    });
    expect(by.walk_in).toMatchObject({ reservations: 1, roomNights: 1, revenue: [] });
    expect(by.phone).toMatchObject({ reservations: 0, noShow: 1 });
    expect(by.other).toMatchObject({ reservations: 0, cancelled: 1 });
  });

  it("reports cancellations, same-day cancellations and no-shows", () => {
    expect(report.cancellations).toMatchObject({
      cancelled: 2, // D, H
      noShow: 1, // E
      sameDay: 1, // D cancelled on its arrival date
      holdExpired: 1, // H
      lostRoomNights: 4, // D 1 + E 2 + H 1
    });
    expect(report.cancellations.rows.map((r) => [r.code, r.kind, r.sameDay])).toEqual([
      ["R-D", "cancel", true],
      ["R-E", "no_show", false],
      ["R-H", "hold_expired", false],
    ]);
  });

  it("computes cash by transaction date per currency, net of reversals", () => {
    expect(report.cash).toEqual([
      {
        currency: "CRC",
        chargesMinor: "0",
        taxesMinor: "0",
        adjustmentsMinor: "0",
        paymentsReceivedMinor: "1000000",
        paymentReversalsMinor: "0",
        refundsMinor: "100000",
        refundReversalsMinor: "100000",
        netReceiptsMinor: "1000000", // 1000000 − 0 − 100000 + 100000
        cancelledNoShowChargesMinor: "0",
      },
      {
        currency: "USD",
        chargesMinor: "45000",
        taxesMinor: "1300",
        adjustmentsMinor: "0",
        paymentsReceivedMinor: "95000", // 40000 + 30000 + 25000
        paymentReversalsMinor: "30000",
        refundsMinor: "2000",
        refundReversalsMinor: "0",
        netReceiptsMinor: "63000", // 95000 − 30000 − 2000
        cancelledNoShowChargesMinor: "5000", // D cancellation charge
      },
    ]);
  });

  it("shows unknown balances as unknown, never as zero", () => {
    // In-range reservations: A,B,C,D,E,F,G,H. Known: A (USD 1300), B (USD 4000, CRC −500), D (USD 5000).
    expect(report.balances.byCurrency).toEqual([
      { currency: "CRC", balanceMinor: "-500", reservations: 1 },
      { currency: "USD", balanceMinor: "10300", reservations: 3 },
    ]);
    expect(report.balances.knownReservations).toBe(3);
    expect(report.balances.unknown).toEqual([
      { code: "R-C", reason: "unreconciled" },
      { code: "R-E", reason: "no_folio" },
      { code: "R-F", reason: "missing" },
      { code: "R-G", reason: "no_folio" },
      { code: "R-H", reason: "no_folio" },
    ]);
  });

  it("summarizes arrivals, departures, in-house and readiness for the operational date", () => {
    const op = report.operational;
    expect(op.arrivals).toEqual({
      reservations: 1,
      rooms: 1,
      items: [{ code: "R-B", status: "in_house", rooms: ["102"] }],
    });
    expect(op.departures).toEqual({
      reservations: 1,
      rooms: 1,
      items: [{ code: "R-F", status: "checked_out", rooms: ["102"] }],
    });
    expect(op.inHouse.reservations).toBe(2); // A (101), B (102)
    expect(op.inHouse.items.map((i) => [i.code, i.rooms])).toEqual([
      ["R-A", ["101"]],
      ["R-B", ["102"]],
    ]);
    expect(op.housekeeping.counts).toEqual({ clean: 1, dirty: 1, unknown: 1, out_of_service: 1 });
    expect(op.openTasks).toEqual({ cleaning: 2, maintenance: 1, overdue: 1 });
  });

  it("treats a snapshot that does not cover the stay's nights as unpriced", () => {
    const facts = fixture();
    facts.prices = facts.prices.map((p) =>
      p.stay_item_id === "b2" ? { ...p, nightly: p.nightly.slice(0, 1) } : p,
    );
    const r = computeReport(facts);
    expect(r.unpricedRoomNights).toBe(3); // F 1 + B2 2
    expect(r.revenue.find((x) => x.currency === "USD")).toMatchObject({
      roomRevenueMinor: "59000", // 77000 − 18000
      pricedRoomNights: 5,
      adrMinor: "11800",
    });
  });

  it("reports no availability instead of 0 % when every room is blocked", () => {
    const facts = fixture();
    facts.rooms = facts.rooms.map((x) => ({ ...x, active: x.id === "R3" }));
    facts.blocks = [
      {
        id: "X",
        room_id: "R3",
        arrival: d("2026-03-01"),
        departure: d("2026-03-05"),
        released_on: null,
      },
    ];
    const r = computeReport(facts);
    expect(r.occupancy.availableRoomNights).toBe(0);
    expect(r.occupancy.occupancyBasisPoints).toBeNull();
    expect(r.revenue.every((x) => x.revparMinor === null)).toBe(true);
    expect(formatPercent(null)).toBe("sin disponibilidad");
  });

  it("parses its own fixture through the boundary schema", () => {
    expect(reportFactsSchema.safeParse(fixture()).success).toBe(true);
  });
});

describe("exact formatting and CSV", () => {
  it("rounds half away from zero with integers only", () => {
    expect(divRoundHalfAway(77000n, 13n)).toBe(5923n);
    expect(divRoundHalfAway(5n, 2n)).toBe(3n);
    expect(divRoundHalfAway(-5n, 2n)).toBe(-3n);
    expect(divRoundHalfAway(4n, 3n)).toBe(1n);
  });

  it("formats minor units exactly beyond Number.MAX_SAFE_INTEGER", () => {
    expect(minorToDecimalString("9007199254740993", 2)).toBe("90071992547409.93");
    expect(minorToDecimalString("-5", 2)).toBe("-0.05");
    expect(minorToDecimalString("0", 2)).toBe("0.00");
    expect(minorToDecimalString("1234", 0)).toBe("1234");
  });

  it("quotes cells and neutralizes formulas", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("-500")).toBe("-500");
    expect(csvCell("-0.05")).toBe("-0.05");
  });

  it("exports metrics, reservations and balances with explicit currency and minor units", () => {
    const report = computeReport(fixture());
    const metrics = exportCsv(report, "metricas").split("\r\n");
    expect(metrics[0]).toBe(
      "seccion,metrica,moneda,valor,unidades_menores,unidad,cobertura,fuente_inventario",
    );
    expect(metrics).toContain(
      "ocupacion,noches_disponibles,,13,,noches,registros_locales_sin_espejo_cloudbeds,unverified",
    );
    expect(metrics).toContain(
      "ocupacion,ocupacion,,76.92,,porcentaje,registros_locales_sin_espejo_cloudbeds,unverified",
    );
    expect(metrics).toContain(
      "ingresos,ingreso_habitacion,USD,770.00,77000,moneda,registros_locales_sin_espejo_cloudbeds,unverified",
    );
    expect(metrics).toContain(
      "ingresos,revpar,CRC,3923.08,392308,moneda,registros_locales_sin_espejo_cloudbeds,unverified",
    );
    expect(metrics).toContain(
      "caja,caja_neta,USD,630.00,63000,moneda,registros_locales_sin_espejo_cloudbeds,unverified",
    );
    expect(metrics).toContain(
      "rango,hasta_inclusive,,2026-03-04,,fecha,registros_locales_sin_espejo_cloudbeds,unverified",
    );
    // Never a cross-currency total.
    expect(metrics.some((l) => /,(USD\+CRC|total),/.test(l))).toBe(false);

    const reservations = exportCsv(report, "reservas").split("\r\n");
    expect(reservations).toContain(
      "R-B,En casa,Booking.com,USD,2026-03-02,2026-03-06,2,5,5,USD,57000,570.00,registros_locales_sin_espejo_cloudbeds,unverified",
    );
    expect(reservations).toContain(
      "R-D,Cancelada,Directa,USD,2026-03-01,2026-03-02,1,1,0,,,,registros_locales_sin_espejo_cloudbeds,unverified",
    );

    const balances = exportCsv(report, "saldos").split("\r\n");
    expect(balances).toContain(
      "R-C,Confirmada,desconocido,,,,registros_locales_sin_espejo_cloudbeds,unverified",
    );
    expect(balances).toContain(
      "R-B,En casa,conocido,CRC,-500,-5.00,registros_locales_sin_espejo_cloudbeds,unverified",
    );
  });
});

describe("report query parsing", () => {
  it("converts inclusive form dates to [from, to)", () => {
    expect(
      parseReportQuery({ desde: "2026-03-01", hasta: "2026-03-04", fecha: "2026-03-02" }),
    ).toEqual({
      status: "ok",
      data: { from: "2026-03-01", to: "2026-03-05", on: "2026-03-02" },
    });
    expect(
      parseReportQuery({ desde: "2026-03-05", hasta: "2026-03-04", fecha: "2026-03-02" }).status,
    ).toBe("validation");
    expect(
      parseReportQuery({ desde: "2026-01-01", hasta: "2027-01-02", fecha: "2026-03-02" }).status,
    ).toBe("validation");
    expect(
      parseReportQuery({ desde: "2026-02-30", hasta: "2026-03-04", fecha: "2026-03-02" }).status,
    ).toBe("validation");
  });

  it("defaults to the current local month", () => {
    expect(defaultReportQuery(d("2026-12-15"))).toEqual({
      from: "2026-12-01",
      to: "2027-01-01",
      on: "2026-12-15",
    });
  });
});
