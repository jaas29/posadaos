// Exact minor-unit formatting for reports and CSV. No floating point is ever involved.

/** "-123456" with scale 2 → "-1234.56"; scale 0 → "-123456". */
export function minorToDecimalString(amountMinor: string, scale: number): string {
  if (!/^-?(0|[1-9]\d*)$/.test(amountMinor)) throw new RangeError(`Monto inválido: ${amountMinor}`);
  const negative = amountMinor.startsWith("-");
  const digits = negative ? amountMinor.slice(1) : amountMinor;
  if (scale === 0) return amountMinor;
  const padded = digits.padStart(scale + 1, "0");
  return `${negative ? "-" : ""}${padded.slice(0, -scale)}.${padded.slice(-scale)}`;
}

/** Hundredths of a percent → "62.50" (dot decimal for CSV). */
export function basisPointsToPercent(bp: number): string {
  return minorToDecimalString(String(bp), 2);
}

/** Spanish display, e.g. "US$1.234,56" — exact via Intl decimal-string input. */
export function formatMoney(amountMinor: string, currency: string, scale: number): string {
  const formatter = new Intl.NumberFormat("es-CR", {
    style: "currency",
    currency,
    minimumFractionDigits: scale,
    maximumFractionDigits: scale,
  });
  return formatter.format(minorToDecimalString(amountMinor, scale) as unknown as number);
}

export function formatPercent(bp: number | null): string {
  if (bp === null) return "sin disponibilidad";
  return `${basisPointsToPercent(bp).replace(".", ",")} %`;
}

/** Scale lookup: configured finance currency first, otherwise ISO 4217 via Intl. */
export function scaleFor(currency: string, configured: ReadonlyMap<string, number>): number {
  const known = configured.get(currency);
  if (known !== undefined) return known;
  return (
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}
