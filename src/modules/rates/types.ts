// Rates module domain types. Money is always integer minor units serialized as decimal
// strings plus an explicit currency; arithmetic uses bigint (ARCHITECTURE section 5).
// Nothing here encodes a real hotel's rates, taxes, fees, currency or policies.
import type { LocalDate } from "@/contracts/dates";
import type { CurrencyCode, Money } from "@/contracts/money";

/** How a tax/fee component is calculated. Percentages use basis points (1% = 100). */
export type ChargeCalculation =
  | { type: "percent_of_room"; basisPoints: number }
  | { type: "fixed_per_night"; amountMinor: string }
  | { type: "fixed_per_person_night"; amountMinor: string }
  | { type: "fixed_per_stay"; amountMinor: string };

export interface ChargeComponent {
  /** Stable machine key, unique within the rate plan. */
  code: string;
  /** Spanish label shown to staff, e.g. "Impuesto (ficticio)". */
  label: string;
  kind: "tax" | "fee";
  calculation: ChargeCalculation;
  /**
   * true: the nightly room amount already contains this component (it is extracted and
   * shown, not added). false: it is added on top of the room amount.
   */
  included: boolean;
}

/**
 * Which nightly rule decides minimum/maximum stay.
 * - arrival_night: the rule stored on the arrival night (common channel convention).
 * - every_night: the strictest min/max across all stay nights.
 */
export type StayLengthBasis = "arrival_night" | "every_night";

export interface RatePlan {
  id: string;
  propertyId: string;
  code: string;
  name: string;
  /** Explicit plan currency. Never inferred from the property or from another plan. */
  currency: CurrencyCode;
  /** Incremented by every accepted change to the plan or any of its nightly rules. */
  revision: number;
  /**
   * "pending" means the owner has not confirmed tax/fee treatment for this plan; quotes
   * then return pending_configuration instead of a price that silently omits charges.
   */
  chargesStatus: "configured" | "pending";
  charges: ChargeComponent[];
  stayLengthBasis: StayLengthBasis;
  /** True for fictional demonstration data that must never be read as hotel policy. */
  isFixture: boolean;
}

/** Dated rule for one rate plan, one room type and one local hotel night. */
export interface NightRule {
  date: LocalDate;
  roomTypeId: string;
  /** Nightly room amount for up to includedOccupancy guests; null = no price set. */
  amountMinor: string | null;
  includedOccupancy: number;
  extraAdultMinor: string;
  extraChildMinor: string;
  minStay: number | null;
  maxStay: number | null;
  stopSell: boolean;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  /** Optional rule-level occupancy limit; the room type maximum always applies too. */
  maxOccupancy: number | null;
  /** Plan revision at which this night was last changed. */
  revision: number;
}

export interface RoomTypeCapacity {
  id: string;
  name: string;
  maxOccupancy: number;
}

export interface QuoteRequest {
  ratePlanId: string;
  roomTypeId: string;
  arrival: LocalDate;
  departure: LocalDate;
  adults: number;
  children: number;
}

export interface ComponentAmount {
  code: string;
  label: string;
  kind: "tax" | "fee";
  included: boolean;
  amount: Money;
}

export interface NightlyLine {
  date: LocalDate;
  /** Base nightly amount for the included occupancy. */
  base: Money;
  extraAdults: number;
  extraChildren: number;
  /** Room amount charged for the night (base + extra guests). */
  room: Money;
  components: ComponentAmount[];
  /** Room amount plus added (non-included) per-night components. */
  total: Money;
  ruleRevision: number;
}

export type RestrictionCode =
  | "min_stay"
  | "max_stay"
  | "stop_sell"
  | "closed_to_arrival"
  | "closed_to_departure"
  | "occupancy_room_type"
  | "occupancy_rule";

export interface RestrictionViolation {
  code: RestrictionCode;
  /** Night (or departure date for closed_to_departure) whose rule prevents the stay. */
  date: LocalDate | null;
  limit?: number;
  message: string;
}

export type MissingConfigurationCode =
  "rate_missing" | "charges_pending" | "charge_invalid" | "included_exceeds_rate";

export interface MissingConfiguration {
  code: MissingConfigurationCode;
  date: LocalDate | null;
  message: string;
}

interface QuoteContext {
  ratePlanId: string;
  ratePlanRevision: number;
  roomTypeId: string;
  arrival: LocalDate;
  departure: LocalDate;
  nights: number;
  adults: number;
  children: number;
  isFixture: boolean;
  /** Quotes never reserve inventory; booking must revalidate in its own transaction. */
  holdsInventory: false;
}

export type StayQuote =
  | (QuoteContext & {
      outcome: "quoted";
      currency: CurrencyCode;
      nightly: NightlyLine[];
      /** Per-stay components (fixed_per_stay), not attributable to one night. */
      stayComponents: ComponentAmount[];
      /** Totals per component across the stay. */
      componentTotals: ComponentAmount[];
      roomTotal: Money;
      includedTotal: Money;
      addedTotal: Money;
      total: Money;
    })
  | (QuoteContext & { outcome: "restricted"; violations: RestrictionViolation[] })
  | (QuoteContext & { outcome: "pending_configuration"; missing: MissingConfiguration[] });

export type QuotedStay = Extract<StayQuote, { outcome: "quoted" }>;
