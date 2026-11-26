// Small formatting helpers for provider payloads: XML escaping, night-run compression and
// exact minor-unit -> decimal conversion (bigint, never floating point).

export function xmlEscape(value: string | number | boolean): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function xmlAttrs(attrs: Record<string, string | number | boolean | null | undefined>) {
  return Object.entries(attrs)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => ` ${k}="${xmlEscape(v as string | number | boolean)}"`)
    .join("");
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Groups consecutive nights with an identical value into inclusive [start, end] runs. */
export function runsOf<T extends { date: string }>(
  nights: readonly T[],
  key: (night: T) => string,
): { start: string; end: string; night: T }[] {
  const runs: { start: string; end: string; night: T; k: string }[] = [];
  for (const night of nights) {
    const k = key(night);
    const last = runs[runs.length - 1];
    if (last && last.k === k && nextDay(last.end) === night.date) {
      last.end = night.date;
    } else {
      runs.push({ start: night.date, end: night.date, night, k });
    }
  }
  return runs.map(({ start, end, night }) => ({ start, end, night }));
}

/** "12345" with scale 2 -> "123.45"; exact. */
export function minorToDecimal(minor: string, scale: number): string {
  if (!/^-?\d+$/.test(minor)) throw new RangeError("importe no válido");
  const value = BigInt(minor);
  if (scale === 0) return value.toString();
  const negative = value < 0n;
  const abs = (negative ? -value : value).toString().padStart(scale + 1, "0");
  const out = `${abs.slice(0, -scale)}.${abs.slice(-scale)}`;
  return negative ? `-${out}` : out;
}

/** "123.45" with scale 2 -> "12345"; rejects more decimals than the scale. */
export function decimalToMinor(decimal: string, scale: number): string | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(decimal.trim());
  if (!match) return null;
  const [, sign, int, frac = ""] = match;
  if (frac.length > scale) return null;
  const minor = BigInt(`${int}${frac.padEnd(scale, "0")}`);
  return (sign ? -minor : minor).toString();
}

/** Parses an ISO instant to epoch milliseconds (monotonic version), or null. */
export function instantVersion(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}
