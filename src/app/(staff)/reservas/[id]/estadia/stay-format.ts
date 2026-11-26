import type { Money } from "@/contracts/money";
import type { RoomReadiness, SettlementState } from "@/modules/reservations";

export const READINESS_LABELS: Record<RoomReadiness, string> = {
  clean: "Lista",
  dirty: "Pendiente de limpieza",
  unknown: "Sin confirmación de limpieza",
  out_of_service: "Fuera de servicio",
};

export const SETTLEMENT_LABELS: Record<SettlementState, string> = {
  settled: "Saldo en cero",
  outstanding: "Saldo pendiente",
  credit: "Crédito a favor del huésped",
  unknown: "Saldo desconocido",
};

/** Exact minor-unit formatting (BigInt), using the currency's standard decimals. */
export function formatMoney(value: Money): string {
  let digits = 2;
  try {
    digits =
      new Intl.NumberFormat("es-CR", {
        style: "currency",
        currency: value.currency,
      }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    digits = 2;
  }
  const minor = BigInt(value.amountMinor);
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const scale = 10n ** BigInt(digits);
  const whole = (abs / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const fraction = digits > 0 ? "," + (abs % scale).toString().padStart(digits, "0") : "";
  return `${negative ? "−" : ""}${value.currency} ${whole}${fraction}`;
}
