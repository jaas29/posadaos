// Hotel nights are property-local calendar dates (YYYY-MM-DD) with [arrival, departure)
// semantics. Instants (audit, provider events) are UTC timestamps, never LocalDate.

declare const localDateBrand: unique symbol;
export type LocalDate = string & { readonly [localDateBrand]: true };

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLocalDate(value: string): value is LocalDate {
  const match = LOCAL_DATE.exec(value);
  if (!match) return false;
  const [, y, m, d] = match.map(Number) as [number, number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function parseLocalDate(value: string): LocalDate {
  if (!isLocalDate(value)) throw new RangeError(`Fecha local inválida: ${value}`);
  return value;
}

function toUtcMidnight(date: LocalDate): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

function fromUtcMidnight(ms: number): LocalDate {
  return new Date(ms).toISOString().slice(0, 10) as LocalDate;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return fromUtcMidnight(toUtcMidnight(date) + days * 86_400_000);
}

/** Number of nights in [arrival, departure). */
export function nightsBetween(arrival: LocalDate, departure: LocalDate): number {
  return Math.round((toUtcMidnight(departure) - toUtcMidnight(arrival)) / 86_400_000);
}

/** Local nights in [from, to). */
export function eachNight(from: LocalDate, to: LocalDate): LocalDate[] {
  const nights: LocalDate[] = [];
  for (let night = from; night < to; night = addDays(night, 1)) nights.push(night);
  return nights;
}

/** Half-open interval overlap: a stay ending on D does not overlap one starting on D. */
export function rangesOverlap(
  a: { arrival: LocalDate; departure: LocalDate },
  b: { arrival: LocalDate; departure: LocalDate },
): boolean {
  return a.arrival < b.departure && b.arrival < a.departure;
}

/** Today's calendar date in the property's IANA time zone. */
export function localToday(timeZone: string, now: Date = new Date()): LocalDate {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return parseLocalDate(`${get("year")}-${get("month")}-${get("day")}`);
}

const SPANISH_DATE = new Intl.DateTimeFormat("es-CR", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** Formats a LocalDate for Spanish UI without shifting it through a time zone. */
export function formatLocalDate(date: LocalDate, formatter: Intl.DateTimeFormat = SPANISH_DATE) {
  return formatter.format(new Date(toUtcMidnight(date)));
}
