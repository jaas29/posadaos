import { money, parseCurrency } from "@/contracts/money";

/** ISO default decimals; the configured finance_currencies scale takes precedence when known. */
export function defaultScale(currency: string): number {
  return (
    new Intl.NumberFormat("es-CR", {
      style: "currency",
      currency: parseCurrency(currency),
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

/** Format integer minor-unit strings without ever converting an amount to Number. */
export function formatFinanceMoney(amountMinor: string, currency: string, scale?: number): string {
  const value = BigInt(money(amountMinor, currency).amountMinor);
  const digits = scale ?? defaultScale(currency);
  const divisor = 10n ** BigInt(digits);
  const magnitude = value < 0n ? -value : value;
  const formatter = new Intl.NumberFormat("es-CR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const parts = formatter
    .formatToParts(magnitude / divisor)
    .map((part) =>
      part.type === "fraction"
        ? (magnitude % divisor).toString().padStart(digits, "0")
        : part.value,
    )
    .join("");
  return `${currency} ${value < 0n ? "−" : ""}${parts}`;
}

export function minorUnitExample(currency: string, scale?: number): string {
  const digits = scale ?? defaultScale(currency);
  const unit = (10n ** BigInt(digits)).toString();
  return `${unit} unidades menores = ${formatFinanceMoney(unit, currency, digits)}`;
}
