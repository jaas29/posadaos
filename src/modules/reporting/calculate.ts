// Pure, deterministic owner-report calculations. Definitions: docs/REPORTS.md and
// ./definitions.ts. Integer arithmetic only (BigInt for money, integer counts); every
// money figure is keyed by currency and never summed across currencies.
import { addDays, eachNight, type LocalDate } from "@/contracts/dates";
import type { ReservationSource, ReservationStatus } from "@/contracts/reservations";
import { RESERVATION_SOURCES } from "@/contracts/reservations";
import type { ReadinessState, ReportFacts } from "./facts";

/** Statuses whose nights count as sold room-nights. Pending holds are tentative. */
export const SOLD_STATUSES: ReadonlySet<ReservationStatus> = new Set([
  "confirmed",
  "in_house",
  "checked_out",
]);

export interface CurrencyAmount {
  currency: string;
  amountMinor: string;
}

export interface NightlyOccupancy {
  night: LocalDate;
  activeRooms: number;
  blockedRooms: number;
  available: number;
  sold: number;
}

export interface CurrencyRevenue {
  currency: string;
  roomRevenueMinor: string;
  pricedRoomNights: number;
  /** Rounded half away from zero to whole minor units; null without priced nights. */
  adrMinor: string | null;
  /** Rounded half away from zero; null when no room-night was available. */
  revparMinor: string | null;
}

export interface SourceRow {
  source: ReservationSource;
  reservations: number;
  roomNights: number;
  revenue: CurrencyAmount[];
  cancelled: number;
  noShow: number;
}

export interface CancellationRow {
  reservationId: string;
  code: string;
  status: "cancelled" | "no_show";
  source: ReservationSource;
  arrival: LocalDate;
  cancelledOn: LocalDate | null;
  kind: "cancel" | "hold_expired" | "no_show" | "unknown";
  sameDay: boolean;
  roomNights: number;
}

export interface CashRow {
  currency: string;
  chargesMinor: string;
  taxesMinor: string;
  adjustmentsMinor: string;
  /** Payments received, as a positive amount (ledger stores payments negative). */
  paymentsReceivedMinor: string;
  paymentReversalsMinor: string;
  refundsMinor: string;
  refundReversalsMinor: string;
  /** paymentsReceived − paymentReversals − refunds + refundReversals. */
  netReceiptsMinor: string;
  /** Charges + taxes posted to cancelled or no-show reservations (subset of the above). */
  cancelledNoShowChargesMinor: string;
}

export type ReservationBalance =
  | { state: "known"; folios: CurrencyAmount[] }
  | { state: "unknown"; reason: "no_folio" | "unreconciled" | "missing" };

export interface ReservationRow {
  reservationId: string;
  code: string;
  status: ReservationStatus;
  source: ReservationSource;
  currency: string;
  arrival: LocalDate;
  departure: LocalDate;
  rooms: number;
  roomNightsInRange: number;
  pricedRoomNightsInRange: number;
  roomRevenueInRange: CurrencyAmount[];
  balance: ReservationBalance;
}

export interface DayMovement {
  reservations: number;
  rooms: number;
  items: { code: string; status: ReservationStatus; rooms: string[] }[];
}

export interface OperationalSummary {
  date: LocalDate;
  arrivals: DayMovement;
  departures: DayMovement;
  inHouse: DayMovement;
  housekeeping: {
    counts: Record<ReadinessState, number>;
    rooms: { roomId: string; code: string; name: string; readiness: ReadinessState }[];
  };
  openTasks: { cleaning: number; maintenance: number; overdue: number };
}

export interface MetricReport {
  /** Coverage is always local records; mirror-only stays are never included. */
  inventorySource: "posadaos" | "cloudbeds" | "unverified";
  property: { id: string; name: string; timezone: string };
  /** Configured minor-unit scale per finance currency (display/CSV only). */
  scales: Record<string, number>;
  /** Property-local nights [from, to). */
  range: { from: LocalDate; to: LocalDate; nights: number };
  occupancy: {
    activeRooms: number;
    blockedRoomNights: number;
    availableRoomNights: number;
    soldRoomNights: number;
    /** Hundredths of a percent (6250 = 62,50 %), half-up; null when nothing available. */
    occupancyBasisPoints: number | null;
  };
  nightly: NightlyOccupancy[];
  revenue: CurrencyRevenue[];
  unpricedRoomNights: number;
  pendingRoomNights: number;
  sources: SourceRow[];
  cancellations: {
    cancelled: number;
    noShow: number;
    sameDay: number;
    holdExpired: number;
    lostRoomNights: number;
    rows: CancellationRow[];
  };
  cash: CashRow[];
  balances: {
    byCurrency: { currency: string; balanceMinor: string; reservations: number }[];
    knownReservations: number;
    unknown: { code: string; reason: "no_folio" | "unreconciled" | "missing" }[];
  };
  reservations: ReservationRow[];
  operational: OperationalSummary;
}

/** Integer division rounded half away from zero; d must be positive. */
export function divRoundHalfAway(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("Divisor debe ser positivo");
  const q = (2n * (n < 0n ? -n : n) + d) / (2n * d);
  return n < 0n ? -q : q;
}

function nightsInRange(arrival: LocalDate, departure: LocalDate, from: LocalDate, to: LocalDate) {
  const start = arrival > from ? arrival : from;
  const end = departure < to ? departure : to;
  return start < end ? eachNight(start, end) : [];
}

function sortedAmounts(map: Map<string, bigint>): CurrencyAmount[] {
  return [...map.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, v]) => ({ currency, amountMinor: v.toString() }));
}

function bump(map: Map<string, bigint>, currency: string, amount: bigint) {
  map.set(currency, (map.get(currency) ?? 0n) + amount);
}

export function computeReport(facts: ReportFacts): MetricReport {
  const { from, to, on } = facts;
  const nights = eachNight(from, to);
  const reservations = new Map(facts.reservations.map((r) => [r.id, r]));
  const roomsById = new Map(facts.rooms.map((x) => [x.id, x]));
  const activeRooms = facts.rooms.filter((x) => x.active);
  const activeIds = new Set(activeRooms.map((x) => x.id));
  const itemsByReservation = new Map<string, ReportFacts["stay_items"]>();
  for (const item of facts.stay_items) {
    const list = itemsByReservation.get(item.reservation_id) ?? [];
    list.push(item);
    itemsByReservation.set(item.reservation_id, list);
  }

  // --- Availability: active rooms minus distinct active rooms blocked that night.
  const soldByNight = new Map<string, number>(nights.map((n) => [n, 0]));
  const nightly: NightlyOccupancy[] = nights.map((night) => {
    const blocked = new Set(
      facts.blocks
        .filter(
          (b) =>
            activeIds.has(b.room_id) &&
            b.arrival <= night &&
            night < b.departure &&
            (b.released_on === null || b.released_on > night),
        )
        .map((b) => b.room_id),
    );
    return {
      night,
      activeRooms: activeRooms.length,
      blockedRooms: blocked.size,
      available: activeRooms.length - blocked.size,
      sold: 0,
    };
  });

  // --- Prices: an accepted snapshot counts only when it covers exactly the stay's nights.
  const priceByItem = new Map<string, { currency: string; byNight: Map<string, bigint> }>();
  for (const price of facts.prices) {
    const item = facts.stay_items.find((s) => s.id === price.stay_item_id);
    if (!item) continue;
    const expected = eachNight(item.arrival, item.departure);
    const dates = price.nightly.map((l) => l.date);
    const exact =
      dates.length === expected.length && expected.every((night, i) => dates[i] === night);
    if (!exact) continue;
    priceByItem.set(item.id, {
      currency: price.currency,
      byNight: new Map(price.nightly.map((l) => [l.date, BigInt(l.room_minor)])),
    });
  }

  // --- Sold nights, revenue and source attribution.
  const revenue = new Map<string, bigint>();
  const pricedNights = new Map<string, number>();
  let soldRoomNights = 0;
  let unpricedRoomNights = 0;
  let pendingRoomNights = 0;
  const sourceRows = new Map<ReservationSource, SourceRow & { revenueMap: Map<string, bigint> }>(
    RESERVATION_SOURCES.map((source) => [
      source,
      {
        source,
        reservations: 0,
        roomNights: 0,
        revenue: [],
        cancelled: 0,
        noShow: 0,
        revenueMap: new Map(),
      },
    ]),
  );
  const reservationRows: ReservationRow[] = [];
  const balances = new Map(facts.balances.map((b) => [b.reservation_id, b]));

  for (const reservation of facts.reservations) {
    const items = itemsByReservation.get(reservation.id) ?? [];
    if (items.length === 0) continue;
    const sold = SOLD_STATUSES.has(reservation.status);
    const pending = reservation.status === "pending" && !reservation.hold_expired;
    let rangeNights = 0;
    let rangePriced = 0;
    const rowRevenue = new Map<string, bigint>();
    for (const item of items) {
      const inRange = nightsInRange(item.arrival, item.departure, from, to);
      rangeNights += inRange.length;
      if (pending) pendingRoomNights += inRange.length;
      const price = priceByItem.get(item.id);
      for (const night of inRange) {
        if (!sold) continue;
        soldRoomNights += 1;
        soldByNight.set(night, (soldByNight.get(night) ?? 0) + 1);
        if (price) {
          rangePriced += 1;
          bump(rowRevenue, price.currency, price.byNight.get(night)!);
          bump(revenue, price.currency, price.byNight.get(night)!);
          pricedNights.set(price.currency, (pricedNights.get(price.currency) ?? 0) + 1);
        } else {
          unpricedRoomNights += 1;
        }
      }
    }
    const src = sourceRows.get(reservation.source)!;
    if (sold && rangeNights > 0) {
      src.reservations += 1;
      src.roomNights += rangeNights;
      for (const [c, v] of rowRevenue) bump(src.revenueMap, c, v);
    }

    const balance = balances.get(reservation.id);
    const arrival = items.reduce((m, i) => (i.arrival < m ? i.arrival : m), items[0]!.arrival);
    const departure = items.reduce(
      (m, i) => (i.departure > m ? i.departure : m),
      items[0]!.departure,
    );
    reservationRows.push({
      reservationId: reservation.id,
      code: reservation.code,
      status: reservation.status,
      source: reservation.source,
      currency: reservation.currency,
      arrival,
      departure,
      rooms: items.length,
      roomNightsInRange: rangeNights,
      pricedRoomNightsInRange: rangePriced,
      roomRevenueInRange: sortedAmounts(rowRevenue),
      balance: !balance
        ? { state: "unknown", reason: "missing" }
        : balance.folios.length === 0
          ? { state: "unknown", reason: "no_folio" }
          : balance.unreconciled
            ? { state: "unknown", reason: "unreconciled" }
            : {
                state: "known",
                folios: sortedAmounts(
                  balance.folios.reduce((m, f) => {
                    bump(m, f.currency, BigInt(f.balance_minor));
                    return m;
                  }, new Map<string, bigint>()),
                ),
              },
    });
  }
  for (const n of nightly) n.sold = soldByNight.get(n.night) ?? 0;

  const availableRoomNights = nightly.reduce((s, n) => s + n.available, 0);
  const blockedRoomNights = nightly.reduce((s, n) => s + n.blockedRooms, 0);
  const revenueRows: CurrencyRevenue[] = sortedAmounts(revenue).map(({ currency, amountMinor }) => {
    const priced = pricedNights.get(currency) ?? 0;
    const total = BigInt(amountMinor);
    return {
      currency,
      roomRevenueMinor: amountMinor,
      pricedRoomNights: priced,
      adrMinor: priced > 0 ? divRoundHalfAway(total, BigInt(priced)).toString() : null,
      revparMinor:
        availableRoomNights > 0
          ? divRoundHalfAway(total, BigInt(availableRoomNights)).toString()
          : null,
    };
  });

  // --- Cancellations / no-shows by first arrival in [from, to).
  const cancellationRows: CancellationRow[] = [];
  for (const reservation of facts.reservations) {
    if (reservation.status !== "cancelled" && reservation.status !== "no_show") continue;
    const items = itemsByReservation.get(reservation.id) ?? [];
    if (items.length === 0) continue;
    const arrival = items.reduce((m, i) => (i.arrival < m ? i.arrival : m), items[0]!.arrival);
    if (arrival < from || arrival >= to) continue;
    const cancelledOn = reservation.cancellation?.on ?? null;
    const kind: CancellationRow["kind"] =
      reservation.status === "no_show" ? "no_show" : (reservation.cancellation?.kind ?? "unknown");
    const src = sourceRows.get(reservation.source)!;
    if (reservation.status === "cancelled") src.cancelled += 1;
    else src.noShow += 1;
    cancellationRows.push({
      reservationId: reservation.id,
      code: reservation.code,
      status: reservation.status,
      source: reservation.source,
      arrival,
      cancelledOn,
      kind,
      sameDay: reservation.status === "cancelled" && cancelledOn === arrival,
      roomNights: items.reduce(
        (s, i) => s + nightsInRange(i.arrival, i.departure, from, to).length,
        0,
      ),
    });
  }
  cancellationRows.sort((a, b) =>
    a.arrival < b.arrival ? -1 : a.arrival > b.arrival ? 1 : a.code < b.code ? -1 : 1,
  );

  // --- Cash and postings by property-local transaction date.
  const cashMaps = new Map<string, Record<string, bigint>>();
  for (const e of facts.entries) {
    const m = cashMaps.get(e.currency) ?? {
      charges: 0n,
      taxes: 0n,
      adjustments: 0n,
      payments: 0n,
      paymentReversals: 0n,
      refunds: 0n,
      refundReversals: 0n,
      cancelled: 0n,
    };
    const amount = BigInt(e.amount_minor);
    if (e.kind === "charge") m.charges! += amount;
    else if (e.kind === "tax") m.taxes! += amount;
    else if (e.kind === "adjustment") m.adjustments! += amount;
    else if (e.kind === "payment") m.payments! += -amount;
    else if (e.kind === "refund") m.refunds! += amount;
    else if (e.kind === "reversal") {
      if (e.reversed_kind === "payment") m.paymentReversals! += amount;
      else if (e.reversed_kind === "refund") m.refundReversals! += -amount;
      else if (e.reversed_kind === "charge") m.charges! += amount;
      else if (e.reversed_kind === "tax") m.taxes! += amount;
      else m.adjustments! += amount;
    }
    if (
      (e.reservation_status === "cancelled" || e.reservation_status === "no_show") &&
      (e.kind === "charge" ||
        e.kind === "tax" ||
        (e.kind === "reversal" && (e.reversed_kind === "charge" || e.reversed_kind === "tax")))
    ) {
      m.cancelled! += amount;
    }
    cashMaps.set(e.currency, m);
  }
  const cash: CashRow[] = [...cashMaps.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([currency, m]) => ({
      currency,
      chargesMinor: m.charges!.toString(),
      taxesMinor: m.taxes!.toString(),
      adjustmentsMinor: m.adjustments!.toString(),
      paymentsReceivedMinor: m.payments!.toString(),
      paymentReversalsMinor: m.paymentReversals!.toString(),
      refundsMinor: m.refunds!.toString(),
      refundReversalsMinor: m.refundReversals!.toString(),
      netReceiptsMinor: (
        m.payments! -
        m.paymentReversals! -
        m.refunds! +
        m.refundReversals!
      ).toString(),
      cancelledNoShowChargesMinor: m.cancelled!.toString(),
    }));

  // --- Balances (current, per currency, only for reservations with a known balance).
  const balanceTotals = new Map<string, bigint>();
  const balanceCounts = new Map<string, number>();
  const unknown: MetricReport["balances"]["unknown"] = [];
  let knownReservations = 0;
  const inRangeRows = reservationRows.filter((r) => r.roomNightsInRange > 0);
  for (const row of inRangeRows) {
    if (row.balance.state === "unknown") {
      unknown.push({ code: row.code, reason: row.balance.reason });
      continue;
    }
    knownReservations += 1;
    for (const f of row.balance.folios) {
      bump(balanceTotals, f.currency, BigInt(f.amountMinor));
      balanceCounts.set(f.currency, (balanceCounts.get(f.currency) ?? 0) + 1);
    }
  }

  return {
    inventorySource: "unverified",
    property: {
      id: facts.property.id,
      name: facts.property.name,
      timezone: facts.property.timezone,
    },
    scales: Object.fromEntries(facts.currencies.map((c) => [c.currency, c.minor_unit_scale])),
    range: { from, to, nights: nights.length },
    occupancy: {
      activeRooms: activeRooms.length,
      blockedRoomNights,
      availableRoomNights,
      soldRoomNights,
      occupancyBasisPoints:
        availableRoomNights > 0
          ? Number(divRoundHalfAway(BigInt(soldRoomNights) * 10000n, BigInt(availableRoomNights)))
          : null,
    },
    nightly,
    revenue: revenueRows,
    unpricedRoomNights,
    pendingRoomNights,
    sources: [...sourceRows.values()].map(({ revenueMap, ...row }) => ({
      ...row,
      revenue: sortedAmounts(revenueMap),
    })),
    cancellations: {
      cancelled: cancellationRows.filter((r) => r.status === "cancelled").length,
      noShow: cancellationRows.filter((r) => r.status === "no_show").length,
      sameDay: cancellationRows.filter((r) => r.sameDay).length,
      holdExpired: cancellationRows.filter((r) => r.kind === "hold_expired").length,
      lostRoomNights: cancellationRows.reduce((s, r) => s + r.roomNights, 0),
      rows: cancellationRows,
    },
    cash,
    balances: {
      byCurrency: sortedAmounts(balanceTotals).map(({ currency, amountMinor }) => ({
        currency,
        balanceMinor: amountMinor,
        reservations: balanceCounts.get(currency) ?? 0,
      })),
      knownReservations,
      unknown,
    },
    reservations: inRangeRows,
    operational: computeOperational(facts, on, itemsByReservation, reservations, roomsById),
  };
}

function computeOperational(
  facts: ReportFacts,
  on: LocalDate,
  itemsByReservation: Map<string, ReportFacts["stay_items"]>,
  reservations: Map<string, ReportFacts["reservations"][number]>,
  roomsById: Map<string, ReportFacts["rooms"][number]>,
): OperationalSummary {
  const roomCodes = (itemId: string, night: LocalDate) =>
    facts.assignments
      .filter(
        (a) => a.stay_item_id === itemId && a.room_id && a.arrival <= night && night < a.departure,
      )
      .map((a) => roomsById.get(a.room_id!)?.code ?? "?");
  const movement = (match: (item: ReportFacts["stay_items"][number]) => LocalDate | null) => {
    const result: DayMovement = { reservations: 0, rooms: 0, items: [] };
    for (const [reservationId, items] of itemsByReservation) {
      const reservation = reservations.get(reservationId)!;
      if (!SOLD_STATUSES.has(reservation.status)) continue;
      const rooms: string[] = [];
      let count = 0;
      for (const item of items) {
        const night = match(item);
        if (night === null) continue;
        count += 1;
        rooms.push(...roomCodes(item.id, night));
      }
      if (count === 0) continue;
      result.reservations += 1;
      result.rooms += count;
      result.items.push({
        code: reservation.code,
        status: reservation.status,
        rooms: rooms.sort(),
      });
    }
    result.items.sort((a, b) => (a.code < b.code ? -1 : 1));
    return result;
  };
  const counts: Record<ReadinessState, number> = {
    clean: 0,
    dirty: 0,
    unknown: 0,
    out_of_service: 0,
  };
  const rooms = facts.readiness.map((r) => {
    counts[r.readiness] += 1;
    const room = roomsById.get(r.room_id);
    return {
      roomId: r.room_id,
      code: room?.code ?? "?",
      name: room?.name ?? "?",
      readiness: r.readiness,
    };
  });
  return {
    date: on,
    arrivals: movement((i) => (i.arrival === on ? on : null)),
    // Departing guests slept in the room the night before the departure date.
    departures: movement((i) => (i.departure === on ? addDays(on, -1) : null)),
    inHouse: movement((i) => (i.arrival <= on && on < i.departure ? on : null)),
    housekeeping: { counts, rooms },
    openTasks: {
      cleaning: facts.open_tasks.filter((t) => t.kind === "cleaning").length,
      maintenance: facts.open_tasks.filter((t) => t.kind === "maintenance").length,
      overdue: facts.open_tasks.filter((t) => t.due_date !== null && t.due_date < on).length,
    },
  };
}
