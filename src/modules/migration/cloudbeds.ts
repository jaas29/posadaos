// Cloudbeds reservation-report source contract (docs/INTEGRATIONS.md §6). Pure parsing:
// strict DD/MM/YYYY text dates, integer occupants/nights, text reservation numbers and
// explicit status mapping. Nothing here guesses currency, rooms or balances.
import { createHash } from "node:crypto";
import { isLocalDate, nightsBetween, type LocalDate } from "@/contracts/dates";
import type { ReservationStatus } from "@/contracts/reservations";

/** Exact headers of the inspected export and the field each feeds. Order is the export's. */
export const CLOUDBEDS_COLUMNS = [
  { key: "name", header: "Nombre" },
  { key: "email", header: "Correo electrónico" },
  { key: "phone", header: "Teléfono" },
  { key: "sourceId", header: "Número de la reserva" },
  { key: "bookedOn", header: "Fecha de la reserva" },
  { key: "arrival", header: "Fecha de llegada" },
  { key: "departure", header: "Salida" },
  { key: "nights", header: "Número de noches" },
  { key: "adults", header: "Adultos" },
  { key: "children", header: "Niños" },
  { key: "status", header: "Estado" },
  { key: "category", header: "Categoría de habitación" },
  { key: "total", header: "Total general" },
  { key: "paid", header: "Monto pagado" },
  { key: "balance", header: "Saldo pendiente" },
  { key: "source", header: "Fuente" },
] as const;

export type ColumnKey = (typeof CLOUDBEDS_COLUMNS)[number]["key"];

/**
 * Optional physical-room column of newer exports. Comma-separated room labels such as
 * "EST(2)", "SUP 5" or "Suite Deluxe 14"; "N/A" or empty means no physical room.
 */
export const CLOUDBEDS_ROOM_HEADER = "Nombre o número de habitación";

/** Text of the 16 required columns, plus `rooms` only when the optional column exists. */
export type SourceText = Record<ColumnKey, string | null> & { rooms?: string | null };

/** One physical room label of the source and the room number it names (last integer). */
export interface SourceRoomLabel {
  label: string;
  number: string | null;
}

/**
 * Splits the optional room column. `null` = no physical room in the source (column absent,
 * empty or N/A): the row keeps category-based, type-level allocation.
 */
export function parseRoomLabels(text: string | null | undefined): SourceRoomLabel[] | null {
  if (text === null || text === undefined) return null;
  const trimmed = text.trim();
  if (trimmed === "" || /^n\/?a$/i.test(trimmed)) return null;
  return trimmed
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((label) => {
      const numbers = label.match(/\d+/g);
      return { label, number: numbers ? String(Number(numbers[numbers.length - 1])) : null };
    });
}

/** Explicit source status map; any other value needs human review. */
export const CLOUDBEDS_STATUS_MAP: Readonly<Record<string, ReservationStatus>> = {
  "Checked Out": "checked_out",
  Confirmado: "confirmed",
  Cancelado: "cancelled",
  Hospedado: "in_house",
  "No Show": "no_show",
  "Confirmación Pendiente": "pending",
};

export const MAX_IMPORT_ROWS = 5000;

export type RawCell = string | number | boolean | Date | null | undefined;

export interface RowIssue {
  code: string;
  message: string;
}

export interface ParsedRow {
  /** 1-based worksheet row number (header is row 1). */
  rowNumber: number;
  text: SourceText;
  /**
   * sha256 of the 16 normalized source values (plus the room column only when the export
   * has it): detects changes on re-import. 16-column files hash exactly as before.
   */
  rowHash: string;
  sourceId: string | null;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  bookedOn: LocalDate | null;
  arrival: LocalDate | null;
  departure: LocalDate | null;
  nights: number | null;
  adults: number | null;
  children: number | null;
  statusLabel: string | null;
  status: ReservationStatus | null;
  category: string | null;
  sourceLabel: string | null;
  /** Physical room labels; null when the source names no room (absent column, empty, N/A). */
  roomLabels: SourceRoomLabel[] | null;
  /** Problems that quarantine the row. */
  issues: RowIssue[];
  /** Non-blocking notes (the original value stays in the source evidence). */
  warnings: RowIssue[];
}

export type SheetParseResult =
  | { status: "ok"; rows: ParsedRow[]; extraHeaders: string[] }
  | { status: "error"; code: string; message: string; missingHeaders?: string[] };

const normalizeHeader = (value: string) => value.normalize("NFC").replace(/\s+/g, " ").trim();

/** Cell to normalized text. Date-typed cells are reported, not reinterpreted. */
function cellText(cell: RawCell): { text: string | null; dateCell: boolean } {
  if (cell === null || cell === undefined) return { text: null, dateCell: false };
  if (cell instanceof Date) return { text: cell.toISOString(), dateCell: true };
  if (typeof cell === "number") {
    return { text: Number.isFinite(cell) ? String(cell) : null, dateCell: false };
  }
  if (typeof cell === "boolean") return { text: cell ? "TRUE" : "FALSE", dateCell: false };
  const text = cell.normalize("NFC").trim();
  return { text: text === "" ? null : text, dateCell: false };
}

const DATE_TEXT = /^(\d{2})\/(\d{2})\/(\d{4})$/;

/** Strict DD/MM/YYYY text -> LocalDate, or null when invalid. */
export function parseSourceDate(text: string): LocalDate | null {
  const match = DATE_TEXT.exec(text);
  if (!match) return null;
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  return isLocalDate(iso) ? iso : null;
}

/** Nonnegative integer from numeric text (or an integral numeric cell). */
export function parseSourceInteger(text: string): number | null {
  if (!/^\d{1,4}$/.test(text)) return null;
  return Number(text);
}

/** Decimal amount text: optional minus, digits, optional . or , decimals. No separators. */
export const AMOUNT_TEXT = /^-?\d{1,19}(?:[.,]\d+)?$/;

export function hashSourceRow(text: SourceText): string {
  const ordered: (string | null)[] = CLOUDBEDS_COLUMNS.map((c) => text[c.key]);
  if (text.rooms !== undefined) ordered.push(text.rooms);
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

const LABELS: Record<ColumnKey, string> = Object.fromEntries(
  CLOUDBEDS_COLUMNS.map((c) => [c.key, c.header]),
) as Record<ColumnKey, string>;

function parseRow(
  cells: RawCell[],
  positions: Map<ColumnKey, number>,
  roomPosition: number | undefined,
  rowNumber: number,
) {
  const issues: RowIssue[] = [];
  const warnings: RowIssue[] = [];
  const text = {} as SourceText;
  const dateCells = new Set<ColumnKey>();
  for (const column of CLOUDBEDS_COLUMNS) {
    const { text: value, dateCell } = cellText(cells[positions.get(column.key)!]);
    text[column.key] = value;
    if (dateCell) dateCells.add(column.key);
  }
  if (roomPosition !== undefined) text.rooms = cellText(cells[roomPosition]).text;

  const sourceId = text.sourceId;
  if (!sourceId)
    issues.push({ code: "missing_source_id", message: "Falta el número de la reserva." });
  else if (sourceId.length > 150)
    issues.push({
      code: "invalid_source_id",
      message: "El número de la reserva es demasiado largo.",
    });

  const fullName = text.name;
  if (!fullName) issues.push({ code: "missing_name", message: "Falta el nombre del huésped." });
  else if (fullName.length > 200)
    issues.push({ code: "invalid_name", message: "El nombre supera 200 caracteres." });

  let email = text.email ? text.email.toLowerCase() : null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    warnings.push({
      code: "invalid_email",
      message: `El correo «${text.email}» no es válido; no se guarda en el perfil (queda en la evidencia de origen).`,
    });
    email = null;
  }
  let phone = text.phone;
  if (phone && phone.length > 40) {
    warnings.push({
      code: "invalid_phone",
      message: "El teléfono supera 40 caracteres; no se guarda en el perfil.",
    });
    phone = null;
  }

  const date = (key: "bookedOn" | "arrival" | "departure", required: boolean) => {
    const value = text[key];
    if (!value) {
      if (required) {
        issues.push({ code: "missing_dates", message: `Falta «${LABELS[key]}».` });
      }
      return null;
    }
    const parsed = dateCells.has(key) ? null : parseSourceDate(value);
    if (!parsed) {
      (required ? issues : warnings).push({
        code: "invalid_date",
        message: `«${LABELS[key]}» debe ser texto DD/MM/AAAA (se recibió «${value}»).`,
      });
    }
    return parsed;
  };
  const bookedOn = date("bookedOn", false);
  const arrival = date("arrival", true);
  const departure = date("departure", true);

  const integer = (key: "nights" | "adults" | "children") => {
    const value = text[key];
    if (!value) {
      issues.push({ code: "missing_value", message: `Falta «${LABELS[key]}».` });
      return null;
    }
    const parsed = parseSourceInteger(value);
    if (parsed === null) {
      issues.push({
        code: "invalid_integer",
        message: `«${LABELS[key]}» debe ser un entero no negativo (se recibió «${value}»).`,
      });
    }
    return parsed;
  };
  const nights = integer("nights");
  const adults = integer("adults");
  const children = integer("children");

  if (arrival && departure) {
    if (departure <= arrival) {
      issues.push({
        code: "departure_not_after_arrival",
        message: "La salida debe ser posterior a la llegada.",
      });
    } else {
      const interval = nightsBetween(arrival, departure);
      if (interval > 366) {
        issues.push({ code: "stay_too_long", message: "La estadía supera 366 noches." });
      } else if (nights !== null && nights !== interval) {
        issues.push({
          code: "nights_mismatch",
          message: `«Número de noches» (${nights}) no coincide con las fechas (${interval}).`,
        });
      }
    }
  }
  if (adults !== null && adults < 1) {
    issues.push({ code: "no_adults", message: "La reserva debe tener al menos un adulto." });
  }
  // A row naming physical rooms is checked per room (type capacity) in the plan; the 20-guest
  // cap applies only to a single type-level stay.
  if (parseRoomLabels(text.rooms) === null && ((adults ?? 0) > 20 || (children ?? 0) > 20)) {
    issues.push({
      code: "occupants_invalid",
      message: "Número de ocupantes fuera de rango (máx. 20).",
    });
  }

  const statusLabel = text.status;
  const status = statusLabel ? (CLOUDBEDS_STATUS_MAP[statusLabel] ?? null) : null;
  if (!statusLabel) issues.push({ code: "missing_status", message: "Falta el estado." });
  else if (!status) {
    issues.push({
      code: "unknown_status",
      message: `Estado «${statusLabel}» desconocido; revíselo manualmente.`,
    });
  }

  if (!text.category) {
    issues.push({ code: "missing_category", message: "Falta la categoría de habitación." });
  }

  for (const key of ["total", "paid", "balance"] as const) {
    const value = text[key];
    if (value && !AMOUNT_TEXT.test(value)) {
      issues.push({
        code: "invalid_amount",
        message: `«${LABELS[key]}» no es un monto válido (se recibió «${value}»).`,
      });
    }
  }

  return {
    rowNumber,
    text,
    rowHash: hashSourceRow(text),
    sourceId,
    fullName,
    email,
    phone,
    bookedOn,
    arrival,
    departure,
    nights,
    adults,
    children,
    statusLabel,
    status,
    category: text.category,
    sourceLabel: text.source,
    roomLabels: parseRoomLabels(text.rooms),
    issues,
    warnings,
  } satisfies ParsedRow;
}

/**
 * Parses the first worksheet's cells. Header row must contain all 16 source headers; the
 * physical-room column is optional and read when present.
 */
export function parseCloudbedsSheet(data: RawCell[][]): SheetParseResult {
  const [header, ...body] = data;
  if (!header || header.every((c) => cellText(c).text === null)) {
    return { status: "error", code: "empty_file", message: "El archivo no contiene encabezados." };
  }
  const positions = new Map<ColumnKey, number>();
  const seen = new Map<string, number>();
  header.forEach((cell, index) => {
    const value = cellText(cell).text;
    if (value) seen.set(normalizeHeader(value), index);
  });
  const missing: string[] = [];
  for (const column of CLOUDBEDS_COLUMNS) {
    const index = seen.get(column.header);
    if (index === undefined) missing.push(column.header);
    else positions.set(column.key, index);
  }
  if (missing.length > 0) {
    return {
      status: "error",
      code: "headers_missing",
      message: `Faltan columnas obligatorias del reporte de reservas: ${missing.join(", ")}. No se importó nada.`,
      missingHeaders: missing,
    };
  }
  const roomPosition = seen.get(CLOUDBEDS_ROOM_HEADER);
  const known = new Set<string>([...CLOUDBEDS_COLUMNS.map((c) => c.header), CLOUDBEDS_ROOM_HEADER]);
  const extraHeaders = [...seen.keys()].filter((h) => !known.has(h));

  const rows: ParsedRow[] = [];
  body.forEach((cells, offset) => {
    if (!cells || cells.every((c) => cellText(c).text === null)) return;
    rows.push(parseRow(cells, positions, roomPosition, offset + 2));
  });
  if (rows.length === 0) {
    return { status: "error", code: "no_rows", message: "El archivo no contiene reservas." };
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    return {
      status: "error",
      code: "too_many_rows",
      message: `El archivo tiene ${rows.length} filas; el máximo por lote es ${MAX_IMPORT_ROWS}.`,
    };
  }
  return { status: "ok", rows, extraHeaders };
}
