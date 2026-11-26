// Exact conversion between staff-entered decimal amounts and integer minor units.
// The number of minor digits comes from ISO 4217 data in Intl, never from floats.

export function currencyDigits(currency: string): number {
  return (
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}

/** "85", "85.5", "85,50" → minor-unit string for the currency; null when invalid. */
export function decimalToMinor(value: string, currency: string): string | null {
  const text = value.trim().replace(",", ".");
  const digits = currencyDigits(currency);
  const pattern =
    digits === 0 ? /^(\d{1,15})$/ : new RegExp(`^(\\d{1,15})(?:\\.(\\d{1,${digits}}))?$`);
  const match = pattern.exec(text);
  if (!match) return null;
  const fraction = (match[2] ?? "").padEnd(digits, "0");
  return (BigInt(match[1]!) * 10n ** BigInt(digits) + BigInt(fraction || "0")).toString();
}

/** Minor-unit string → plain decimal string ("8550" USD → "85.50"). */
export function minorToDecimal(amountMinor: string, currency: string): string {
  const digits = currencyDigits(currency);
  const negative = amountMinor.startsWith("-");
  const raw = (negative ? amountMinor.slice(1) : amountMinor).padStart(digits + 1, "0");
  const whole = raw.slice(0, raw.length - digits);
  const fraction = raw.slice(raw.length - digits);
  return `${negative ? "-" : ""}${whole}${digits > 0 ? `.${fraction}` : ""}`;
}

/** Spanish display with currency, exact for any size (Intl accepts decimal strings). */
export function formatMinor(amountMinor: string, currency: string): string {
  const formatter = new Intl.NumberFormat("es-CR", { style: "currency", currency });
  return formatter.format(minorToDecimal(amountMinor, currency) as unknown as number);
}
