// Pure experience rules: labels, allowed transitions, totals, commission and the
// deterministic finance inputs that make the folio charge exactly-once.
import type { PostEntryInput } from "@/modules/finance";

export const BOOKING_STATUSES = ["requested", "confirmed", "declined", "cancelled"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export type ExperienceKind = "tour" | "transport";
export type PricingUnit = "per_person" | "per_booking";
export type ChargePolicy = "on_confirmation" | "manual";
export type BookingAction = "confirm" | "decline" | "cancel" | "change";

export const STATUS_LABELS: Record<BookingStatus, string> = {
  requested: "Pendiente del proveedor",
  confirmed: "Confirmada por proveedor",
  declined: "Rechazada por proveedor",
  cancelled: "Cancelada",
};
export const KIND_LABELS: Record<ExperienceKind, string> = {
  tour: "Tour",
  transport: "Transporte",
};
export const PRICING_LABELS: Record<PricingUnit, string> = {
  per_person: "por persona",
  per_booking: "por servicio",
};
export const CHARGE_POLICY_LABELS: Record<ChargePolicy, string> = {
  on_confirmation: "Cargar al folio al confirmar el proveedor",
  manual: "Cargar al folio solo por acción del personal",
};

const ALLOWED: Record<BookingAction, readonly BookingStatus[]> = {
  change: ["requested"],
  confirm: ["requested"],
  decline: ["requested"],
  cancel: ["requested", "confirmed"],
};

/** Mirrors experiences_mutate's transition rules for showing only valid controls. */
export function canApply(action: BookingAction, status: BookingStatus): boolean {
  return ALLOWED[action].includes(status);
}

/** Total sale (or cost) in minor units; never floating point. */
export function lineTotal(unitMinor: string, unit: PricingUnit, pax: number): string {
  if (!Number.isInteger(pax) || pax < 1) throw new RangeError("Cantidad de personas inválida.");
  return (BigInt(unitMinor) * BigInt(unit === "per_person" ? pax : 1)).toString();
}

/** Commission/margin when the supplier cost is known; null otherwise (never invented). */
export function commission(totalMinor: string, costMinor: string | null): string | null {
  return costMinor === null ? null : (BigInt(totalMinor) - BigInt(costMinor)).toString();
}

export type ChargeState = "not_due" | "pending" | "posted" | "reversed";

/**
 * Folio state of a booking. A confirmed booking without a linked charge is pending (posting
 * failed, was not permitted, or the policy is manual). A cancelled booking keeps its charge
 * until a staff member with finance permission reverses it explicitly.
 */
export function chargeState(b: {
  status: BookingStatus;
  chargeEntryId: string | null;
  reversalEntryId: string | null;
}): ChargeState {
  if (b.reversalEntryId) return "reversed";
  if (b.chargeEntryId) return "posted";
  return b.status === "confirmed" ? "pending" : "not_due";
}

export const CHARGE_STATE_LABELS: Record<ChargeState, string> = {
  not_due: "Sin cargo",
  pending: "Cargo pendiente",
  posted: "Cargado al folio",
  reversed: "Cargo revertido",
};

/** Idempotency keys derived from the booking so every retry reuses the same request. */
export const financeKeys = {
  folio: (reservationId: string, currency: string) => `exp-folio:${reservationId}:${currency}`,
  charge: (bookingId: string) => `exp-charge:${bookingId}`,
  link: (bookingId: string) => `exp-link:${bookingId}`,
  reverse: (bookingId: string, formKey: string) => `exp-reverse:${bookingId}:${formKey}`,
  unlink: (entryId: string) => `exp-unlink:${entryId}`,
};

export const chargeSourceReference = (bookingId: string) => `experiencia:${bookingId}`;

export interface ChargeableBooking {
  id: string;
  kind: ExperienceKind;
  itemName: string;
  serviceDate: string;
  startTime: string;
  pax: number;
  totalMinor: string;
  currency: string;
  supplierName: string;
  supplierReference: string | null;
}

/**
 * The exact finance request for a booking's charge. Built only from the booking's
 * immutable confirmation snapshot, so a repeated submit sends an identical payload and
 * the finance ledger replays it instead of posting twice.
 */
export function chargeEntryInput(b: ChargeableBooking, folioId: string): PostEntryInput {
  const description =
    `${KIND_LABELS[b.kind]}: ${b.itemName} · ${b.serviceDate} ${b.startTime.slice(0, 5)} · ${b.pax} pax`.slice(
      0,
      300,
    );
  return {
    idempotencyKey: financeKeys.charge(b.id),
    folioId,
    kind: "charge",
    amountMinor: b.totalMinor,
    currency: b.currency,
    description,
    reason:
      `Experiencia confirmada por ${b.supplierName} (ref. ${b.supplierReference ?? "sin referencia"})`.slice(
        0,
        1000,
      ),
    sourceReference: chargeSourceReference(b.id),
  };
}
