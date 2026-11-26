// Accepted price evidence. A booking stores an immutable SQL snapshot of the quote accepted
// by staff; later rate edits change future quotes only. The reservation transaction owns
// persistence and revalidates the quote against the canonical rates functions.
import type { LocalDate } from "@/contracts/dates";
import type { Money } from "@/contracts/money";
import type { ComponentAmount, NightlyLine, QuotedStay } from "./types";

export const PRICE_SNAPSHOT_VERSION = 1;

export interface AcceptedPriceSnapshot {
  version: typeof PRICE_SNAPSHOT_VERSION;
  ratePlanId: string;
  ratePlanRevision: number;
  roomTypeId: string;
  arrival: LocalDate;
  departure: LocalDate;
  adults: number;
  children: number;
  currency: string;
  nightly: readonly NightlyLine[];
  stayComponents: readonly ComponentAmount[];
  componentTotals: readonly ComponentAmount[];
  roomTotal: Money;
  includedTotal: Money;
  addedTotal: Money;
  total: Money;
  isFixture: boolean;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Immutable, JSON-safe copy of a quoted stay (structuredClone breaks shared references). */
export function toPriceSnapshot(quote: QuotedStay): AcceptedPriceSnapshot {
  return deepFreeze(
    structuredClone({
      version: PRICE_SNAPSHOT_VERSION,
      ratePlanId: quote.ratePlanId,
      ratePlanRevision: quote.ratePlanRevision,
      roomTypeId: quote.roomTypeId,
      arrival: quote.arrival,
      departure: quote.departure,
      adults: quote.adults,
      children: quote.children,
      currency: quote.currency,
      nightly: quote.nightly,
      stayComponents: quote.stayComponents,
      componentTotals: quote.componentTotals,
      roomTotal: quote.roomTotal,
      includedTotal: quote.includedTotal,
      addedTotal: quote.addedTotal,
      total: quote.total,
      isFixture: quote.isFixture,
    }) as AcceptedPriceSnapshot,
  );
}

/**
 * True when a fresh in-transaction quote still produces exactly the accepted price. The
 * reservation transaction must reject (price changed) instead of silently re-pricing.
 */
export function snapshotMatches(snapshot: AcceptedPriceSnapshot, fresh: QuotedStay): boolean {
  const comparable = (value: Omit<AcceptedPriceSnapshot, "version" | "ratePlanRevision">) =>
    JSON.stringify([
      value.ratePlanId,
      value.roomTypeId,
      value.arrival,
      value.departure,
      value.adults,
      value.children,
      value.currency,
      value.nightly.map((n) => [n.date, n.room, n.total, n.components]),
      value.stayComponents,
      value.total,
    ]);
  return comparable(snapshot) === comparable(toPriceSnapshot(fresh));
}
