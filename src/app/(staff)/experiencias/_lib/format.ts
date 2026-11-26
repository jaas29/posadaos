import { formatFinanceMoney } from "@/modules/finance";
import type { BookingStatus, ChargeState } from "@/modules/experiences";

export const STATUS_BADGE: Record<BookingStatus, string> = {
  requested: "border-amber-300 bg-amber-50 text-amber-900",
  confirmed: "border-emerald-300 bg-emerald-50 text-emerald-900",
  declined: "border-red-300 bg-red-50 text-red-900",
  cancelled: "border-stone-300 bg-stone-100 text-stone-700",
};

export const CHARGE_BADGE: Record<ChargeState, string> = {
  not_due: "border-stone-200 bg-white text-stone-600",
  pending: "border-amber-300 bg-amber-50 text-amber-900",
  posted: "border-brand-100 bg-brand-50 text-brand-900",
  reversed: "border-stone-300 bg-stone-100 text-stone-700",
};

/** Formats integer minor units with the property's configured scale when known. */
export function money(amountMinor: string, currency: string, scales?: Map<string, number>) {
  return formatFinanceMoney(amountMinor, currency, scales?.get(currency));
}

/** Converts minor units back to the major-unit text staff type ("65" or "65,50"). */
export function minorToMajorText(amountMinor: string, scale: number): string {
  if (scale === 0) return amountMinor;
  const padded = amountMinor.padStart(scale + 1, "0");
  const whole = padded.slice(0, -scale);
  const fraction = padded.slice(-scale).replace(/0+$/, "");
  return fraction ? `${whole},${fraction}` : whole;
}
