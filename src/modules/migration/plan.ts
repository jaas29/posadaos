// Preview plan: maps parsed source rows to guest / reservation / stay-item proposals,
// detects duplicates and quarantines what cannot be imported without guessing. Pure:
// the same plan is recomputed at apply time from the stored file and owner choices.
import type { LocalDate } from "@/contracts/dates";
import { STATUS_LABELS, type ReservationStatus } from "@/contracts/reservations";
import { parseSignedMajorAmount } from "@/modules/finance/validation";
import type { ParsedRow, RowIssue, SourceRoomLabel } from "./cloudbeds";

export interface PlanRoom {
  id: string;
  code: string;
  name: string;
}

export interface PlanRoomType {
  id: string;
  code: string;
  name: string;
  maxOccupancy: number;
  /** Active physical rooms; needed to resolve the optional source room column. */
  rooms?: PlanRoom[];
}

export interface ConfirmedCurrency {
  currency: string;
  scale: number;
}

/**
 * `update`: the source row changed since its previous import; applying it updates the imported
 * reservation (Cloudbeds prevails). `changed_since_import` remains only in batches recorded
 * before updates existed.
 */
export type PlanOutcome =
  | "new"
  | "already_imported"
  | "update"
  | "changed_since_import"
  | "duplicate_in_file"
  | "quarantined";

export type FinancialPlan = "ready" | "already_recorded" | "pending_currency" | "none";

export interface ImportSummaryProposal {
  sourceStatus: string;
  totalMinor: string | null;
  paidMinor: string | null;
  reportedBalanceMinor: string | null;
}

/** One stay item of a proposal: a physical room (or none) with its share of the guests. */
export interface StayItemProposal {
  roomTypeId: string;
  roomTypeName: string;
  roomId: string | null;
  roomCode: string | null;
  sourceLabel: string | null;
  adults: number;
  children: number;
}

export interface BookingProposal {
  fullName: string;
  email: string | null;
  phone: string | null;
  status: ReservationStatus;
  /** First item's type (all items when the source names no room). */
  roomTypeId: string;
  roomTypeName: string;
  arrival: LocalDate;
  departure: LocalDate;
  /** Reservation totals from the source. */
  adults: number;
  children: number;
  notes: string;
  /** One item per source room; a single type-level item when the source names no room. */
  items: StayItemProposal[];
  /** True when guests were split across several rooms by rule, not by the source. */
  autoSplit: boolean;
  /**
   * Update of a cancellation/no-show that only changes the status and releases rooms; the
   * reservation's existing stay items are kept as history (`items` is empty).
   */
  statusOnly?: boolean;
  /** Non-blocking notes recorded with the row (history inferred, status-only update...). */
  warnings?: RowIssue[];
}

export interface PlannedRow {
  row: ParsedRow;
  outcome: PlanOutcome;
  reasons: RowIssue[];
  booking: BookingProposal | null;
  financial: FinancialPlan;
  summary: ImportSummaryProposal | null;
  /** For `update` rows: Cloudbeds-owned fields that would change (empty when unknown). */
  diff: FieldChange[];
}

/** Current state of an imported reservation, for the preview's before -> after diff. */
export interface ReservationSnapshot {
  status: ReservationStatus;
  arrival: LocalDate | null;
  departure: LocalDate | null;
  /** Physical room codes, or room type codes for type-level stays. */
  rooms: string[];
  adults: number;
  children: number;
  guestName: string | null;
  email: string | null;
  phone: string | null;
  /** Current (non-superseded) imported amounts, minor units. */
  amounts: {
    totalMinor: string | null;
    paidMinor: string | null;
    balanceMinor: string | null;
  } | null;
  /** The reservation changed in PosadaOS since it was imported. */
  localModified: boolean;
}

export interface FieldChange {
  field: "status" | "dates" | "rooms" | "guests" | "guest" | "amounts";
  label: string;
  before: string;
  after: string;
}

export type CategoryResolution =
  | { kind: "mapped"; roomTypeId: string; auto: boolean }
  | { kind: "combined" }
  | { kind: "unmapped" };

export interface CategorySummary {
  label: string;
  key: string;
  rows: number;
  resolution: CategoryResolution;
}

export interface PlanCounts {
  rows: number;
  new: number;
  alreadyImported: number;
  changed: number;
  /** Previously imported reservations a newer export will update. */
  updates: number;
  duplicates: number;
  quarantined: number;
  financialReady: number;
  financialPendingCurrency: number;
  /** Importable rows placed in physical rooms named by the source room column. */
  withRooms: number;
}

export interface CurrencyTotals {
  currency: string;
  scale: number;
  totalMinor: string;
  paidMinor: string;
  reportedBalanceMinor: string;
  rows: number;
}

export interface ImportPlan {
  rows: PlannedRow[];
  counts: PlanCounts;
  categories: CategorySummary[];
  currency: ConfirmedCurrency | null;
  totals: CurrencyTotals | null;
  /** Latest "Fecha de la reserva" in the file: the export is at least this recent. */
  latestBookedOn: LocalDate | null;
}

export interface PlanInput {
  rows: ParsedRow[];
  roomTypes: PlanRoomType[];
  /** Owner choices: normalized category key -> room type id ("" = leave unmapped). */
  categoryMap: Record<string, string>;
  /** Previously imported source ids and the row hash recorded then. */
  existing: Map<string, string>;
  /** Source ids whose financial summary was already recorded. */
  recordedSummaries: Set<string>;
  currency: ConfirmedCurrency | null;
  /** Current state of previously imported reservations whose row changed (by source id). */
  current?: Map<string, ReservationSnapshot>;
}

/** Accent-, case- and whitespace-insensitive key for a category label. */
export function categoryKey(label: string): string {
  return label.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * A label that names several categories, a package or a unit quantity cannot be
 * allocated to one room type without additional evidence.
 */
export function isCombinedCategory(label: string): boolean {
  const key = categoryKey(label);
  return (
    /[,+/&;|]/.test(key) ||
    /\s(y|and|con)\s/.test(key) ||
    /^\d+\s*(x\s*)?\D/.test(key) ||
    /\sx\s*\d+$/.test(key) ||
    /\(\s*\d+\s*\)/.test(key)
  );
}

export function resolveCategory(
  label: string,
  roomTypes: PlanRoomType[],
  categoryMap: Record<string, string>,
): CategoryResolution {
  if (isCombinedCategory(label)) return { kind: "combined" };
  const key = categoryKey(label);
  if (Object.hasOwn(categoryMap, key)) {
    const chosen = categoryMap[key];
    const type = roomTypes.find((t) => t.id === chosen);
    return type ? { kind: "mapped", roomTypeId: type.id, auto: false } : { kind: "unmapped" };
  }
  const match = roomTypes.find((t) => categoryKey(t.name) === key || categoryKey(t.code) === key);
  return match ? { kind: "mapped", roomTypeId: match.id, auto: true } : { kind: "unmapped" };
}

/**
 * Problems that must not block a newer export's cancellation/no-show of an imported reservation:
 * they concern allocation (category, rooms, occupancy), which a status-only update keeps as is.
 */
export const STATUS_ONLY_TOLERATED: ReadonlySet<string> = new Set([
  "combined_category",
  "unknown_category",
  "missing_category",
  "occupancy_exceeded",
  "occupants_invalid",
  "rooms_exceed_adults",
  "unknown_room",
  "ambiguous_room",
  "repeated_room",
]);

/**
 * Room type for cancelled/no-show HISTORY only (holds no inventory): a package label such as
 * "Superior (Paquete de Oferta)" resolves to its base category, and a combination resolves only
 * when every part names the same single type ("Superior (Paquete…), Superior"). Anything
 * naming two types stays unresolved (quarantined) rather than guessed.
 */
export function resolveHistoryType(
  label: string,
  roomTypes: PlanRoomType[],
  categoryMap: Record<string, string>,
): PlanRoomType | null {
  const parts = label
    .split(",")
    .map((part) => part.replace(/\([^)]*\)/g, "").trim())
    .filter((part) => part !== "");
  if (parts.length === 0) return null;
  const ids = new Set<string>();
  for (const part of parts) {
    const resolution = resolveCategory(part, roomTypes, categoryMap);
    if (resolution.kind !== "mapped") return null;
    ids.add(resolution.roomTypeId);
  }
  if (ids.size !== 1) return null;
  return roomTypes.find((t) => t.id === [...ids][0]) ?? null;
}

export type RoomResolution =
  | { kind: "none" }
  | { kind: "resolved"; rooms: { room: PlanRoom; type: PlanRoomType; label: string }[] }
  | { kind: "invalid"; reason: RowIssue };

/**
 * Matches each source room label to exactly one active room of the property: by an exact
 * code/name match, else by the label's last integer against a numeric room code. Anything else
 * (no number, unknown, ambiguous, repeated) is quarantined rather than guessed.
 */
export function resolveRooms(
  labels: SourceRoomLabel[] | null,
  roomTypes: PlanRoomType[],
): RoomResolution {
  if (!labels) return { kind: "none" };
  const candidates = roomTypes.flatMap((type) =>
    (type.rooms ?? []).map((room) => ({ room, type })),
  );
  const norm = (v: string) => v.normalize("NFC").trim().toLowerCase();
  const resolved: { room: PlanRoom; type: PlanRoomType; label: string }[] = [];
  for (const { label, number } of labels) {
    // An exact code/name match wins; otherwise the label's last integer against numeric codes.
    const exact = candidates.filter(
      ({ room }) => norm(room.code) === norm(label) || norm(room.name) === norm(label),
    );
    const matches =
      exact.length > 0
        ? exact
        : candidates.filter(
            ({ room }) =>
              number !== null && /^\d+$/.test(room.code) && String(Number(room.code)) === number,
          );
    if (matches.length !== 1) {
      return {
        kind: "invalid",
        reason:
          matches.length === 0
            ? {
                code: "unknown_room",
                message: `La habitación «${label}» no corresponde a ninguna habitación activa del hotel.`,
              }
            : {
                code: "ambiguous_room",
                message: `La habitación «${label}» coincide con varias habitaciones del hotel.`,
              },
      };
    }
    const match = matches[0]!;
    if (resolved.some((r) => r.room.id === match.room.id)) {
      return {
        kind: "invalid",
        reason: {
          code: "repeated_room",
          message: `La habitación «${label}» aparece más de una vez en la misma reserva.`,
        },
      };
    }
    resolved.push({ ...match, label });
  }
  return { kind: "resolved", rooms: resolved };
}

/**
 * Splits a reservation's guests across its rooms: adults round-robin (every room needs at
 * least one), then each child to the room with the fewest guests so far (lowest index on
 * ties). Returns null when there are fewer adults than rooms.
 */
export function splitOccupants(
  adults: number,
  children: number,
  rooms: number,
): { adults: number; children: number }[] | null {
  if (rooms < 1 || adults < rooms) return null;
  const split = Array.from({ length: rooms }, (_, i) => ({
    adults: Math.floor(adults / rooms) + (i < adults % rooms ? 1 : 0),
    children: 0,
  }));
  const total = (r: { adults: number; children: number }) => r.adults + r.children;
  for (let c = 0; c < children; c++) {
    let target = 0;
    for (let i = 1; i < rooms; i++) if (total(split[i]!) < total(split[target]!)) target = i;
    split[target]!.children += 1;
  }
  return split;
}

function notesHeader(row: ParsedRow): string[] {
  const parts = [
    "Importada desde el reporte de reservas de Cloudbeds.",
    `Número de reserva de origen: ${row.sourceId}.`,
    `Estado de origen: ${row.statusLabel}.`,
    `Categoría de origen: ${row.category}.`,
  ];
  if (row.sourceLabel) parts.push(`Fuente: ${row.sourceLabel}.`);
  if (row.text.bookedOn) parts.push(`Fecha de la reserva: ${row.text.bookedOn}.`);
  return parts;
}

function bookingNotes(row: ParsedRow): string {
  const parts = notesHeader(row);
  parts.push("Sin habitación física asignada en el origen.");
  return parts.join(" ").slice(0, 4000);
}

function roomBookingNotes(row: ParsedRow, rooms: number): string {
  const parts = notesHeader(row);
  parts.push(`Habitación de origen: ${row.text.rooms}.`);
  if (rooms > 1) {
    parts.push(
      `Ocupación repartida automáticamente entre ${rooms} habitaciones (${row.adults} adultos y ${row.children} niños en total).`,
    );
  }
  return parts.join(" ").slice(0, 4000);
}

function sumMinor(values: (string | null)[]): string {
  return values.reduce((sum, v) => sum + (v ? BigInt(v) : 0n), 0n).toString();
}

export function buildImportPlan(input: PlanInput): ImportPlan {
  const { rows, roomTypes, categoryMap, existing, recordedSummaries, currency } = input;
  const typeById = new Map(roomTypes.map((t) => [t.id, t]));

  // Duplicate source ids within the file.
  const bySource = new Map<string, ParsedRow[]>();
  for (const row of rows) {
    if (!row.sourceId) continue;
    const group = bySource.get(row.sourceId) ?? [];
    group.push(row);
    bySource.set(row.sourceId, group);
  }

  const categoryCounts = new Map<string, { label: string; rows: number }>();
  const planned: PlannedRow[] = rows.map((row) => {
    const reasons: RowIssue[] = [...row.issues];
    /** Non-blocking notes shown with the row and recorded by the database. */
    const warnings: RowIssue[] = [];
    let duplicateOf: number | null = null;
    // Cancelled/no-show stays hold no inventory: they are history, not allocations.
    const historyOnly = row.status === "cancelled" || row.status === "no_show";
    const statusLabel = row.status ? STATUS_LABELS[row.status].toLowerCase() : "";

    if (row.sourceId) {
      const group = bySource.get(row.sourceId)!;
      if (group.length > 1) {
        const identical = group.every((r) => r.rowHash === group[0]!.rowHash);
        if (!identical) {
          reasons.push({
            code: "conflicting_duplicate",
            message: `El número de reserva se repite con datos distintos (filas ${group.map((r) => r.rowNumber).join(", ")}).`,
          });
        } else if (group[0] !== row) {
          duplicateOf = group[0]!.rowNumber;
        }
      }
    }

    let roomType: PlanRoomType | undefined;
    let items: StayItemProposal[] | null = null;
    let autoSplit = false;
    const roomResolution = resolveRooms(row.roomLabels, roomTypes);
    if (roomResolution.kind === "invalid") {
      reasons.push(roomResolution.reason);
    } else if (roomResolution.kind === "resolved") {
      // Physical rooms decide the room types; the source category remains evidence only.
      const n = roomResolution.rooms.length;
      const split =
        row.adults !== null && row.children !== null
          ? splitOccupants(row.adults, row.children, n)
          : null;
      if (row.adults !== null && row.children !== null && !split) {
        reasons.push({
          code: "rooms_exceed_adults",
          message: `La reserva tiene ${n} habitaciones y ${row.adults} adultos; cada habitación necesita al menos un adulto.`,
        });
      } else if (split) {
        autoSplit = n > 1;
        items = roomResolution.rooms.map(({ room, type, label }, i) => ({
          roomTypeId: type.id,
          roomTypeName: type.name,
          roomId: room.id,
          roomCode: room.code,
          sourceLabel: label,
          adults: split[i]!.adults,
          children: split[i]!.children,
        }));
        const over = items.find(
          (item) => item.adults + item.children > typeById.get(item.roomTypeId)!.maxOccupancy,
        );
        if (over && historyOnly) {
          warnings.push({
            code: "history_occupancy",
            message: `Reserva ${statusLabel}: ${over.adults + over.children} ocupantes en la habitación ${over.roomCode} superan su capacidad; se guarda solo como historial (no ocupa inventario).`,
          });
        } else if (over) {
          reasons.push({
            code: "occupancy_exceeded",
            message: `${over.adults + over.children} ocupantes en la habitación ${over.roomCode} superan la capacidad de «${over.roomTypeName}» (${typeById.get(over.roomTypeId)!.maxOccupancy}).`,
          });
        }
      }
    } else if (row.category) {
      const key = categoryKey(row.category);
      const entry = categoryCounts.get(key) ?? { label: row.category, rows: 0 };
      entry.rows += 1;
      categoryCounts.set(key, entry);
      const resolution = resolveCategory(row.category, roomTypes, categoryMap);
      const historyType =
        historyOnly && resolution.kind !== "mapped"
          ? resolveHistoryType(row.category, roomTypes, categoryMap)
          : null;
      if (historyType) {
        roomType = historyType;
        warnings.push({
          code: "history_type_inferred",
          message: `Reserva ${statusLabel} importada como historial del tipo «${historyType.name}» (categoría de origen «${row.category}»); no ocupa inventario.`,
        });
        if (
          row.adults !== null &&
          row.children !== null &&
          row.adults + row.children > historyType.maxOccupancy
        ) {
          warnings.push({
            code: "history_occupancy",
            message: `Reserva ${statusLabel}: ${row.adults + row.children} ocupantes superan la capacidad de «${historyType.name}»; se guarda solo como historial.`,
          });
        }
      } else if (resolution.kind === "combined") {
        reasons.push({
          code: "combined_category",
          message: `La categoría «${row.category}» combina habitaciones, paquetes o cantidades; no se asignan habitaciones automáticamente.`,
        });
      } else if (resolution.kind === "unmapped") {
        reasons.push({
          code: "unknown_category",
          message: `La categoría «${row.category}» no corresponde a un tipo de habitación; asígnela en la vista previa o corrija el origen.`,
        });
      } else {
        roomType = typeById.get(resolution.roomTypeId);
        const tooMany =
          roomType &&
          row.adults !== null &&
          row.children !== null &&
          row.adults + row.children > roomType.maxOccupancy;
        if (tooMany && historyOnly) {
          warnings.push({
            code: "history_occupancy",
            message: `Reserva ${statusLabel}: ${row.adults! + row.children!} ocupantes superan la capacidad de «${roomType!.name}»; se guarda solo como historial.`,
          });
        } else if (tooMany && roomType) {
          reasons.push({
            code: "occupancy_exceeded",
            message: `${row.adults! + row.children!} ocupantes superan la capacidad de «${roomType.name}» (${roomType.maxOccupancy}); la cantidad de unidades no consta en el origen.`,
          });
        }
      }
    }

    // Money: only with an explicitly confirmed currency (decimal-safe, exact).
    const amountTexts = [row.text.total, row.text.paid, row.text.balance];
    const hasAmounts = amountTexts.some((t) => t !== null);
    let summary: ImportSummaryProposal | null = null;
    if (hasAmounts && currency && !row.issues.some((i) => i.code === "invalid_amount")) {
      const toMinor = (text: string | null, label: string) => {
        if (text === null) return null;
        const parsed = parseSignedMajorAmount(text, currency.scale);
        if (!parsed.ok) {
          reasons.push({
            code: "invalid_amount",
            message: `«${label}» (${text}) no es válido en ${currency.currency}: ${parsed.message}`,
          });
          return null;
        }
        return parsed.minor;
      };
      summary = {
        sourceStatus: row.statusLabel ?? "",
        totalMinor: toMinor(row.text.total, "Total general"),
        paidMinor: toMinor(row.text.paid, "Monto pagado"),
        reportedBalanceMinor: toMinor(row.text.balance, "Saldo pendiente"),
      };
    }

    // A newer export cancelling (or marking no-show) an imported reservation must apply even when
    // its category/rooms/occupancy cannot be interpreted: the status changes, rooms are released
    // and the existing stay items stay as history. Without source rooms, the existing items are
    // kept as well (Cloudbeds reports cancelled stays as "N/A").
    const updateCandidate =
      !!row.sourceId &&
      existing.has(row.sourceId) &&
      existing.get(row.sourceId) !== row.rowHash &&
      duplicateOf === null;
    let statusOnly = false;
    if (
      updateCandidate &&
      historyOnly &&
      reasons.every((r) => STATUS_ONLY_TOLERATED.has(r.code)) &&
      (row.roomLabels === null || reasons.length > 0)
    ) {
      statusOnly = true;
      const skipped = reasons.splice(0, reasons.length);
      warnings.length = 0;
      warnings.push({
        code: "status_only_update",
        message:
          `Se aplica solo el estado «${STATUS_LABELS[row.status!]}» y se liberan las habitaciones; ` +
          `las estadías existentes se conservan como historial (origen: categoría «${row.category ?? "—"}», ` +
          `habitación «${row.text.rooms ?? "—"}»)` +
          (skipped.length > 0
            ? `. No interpretable: ${skipped.map((r) => r.message).join(" ")}`
            : "."),
      });
    }

    // A row identical to what is already imported is a no-op. Allocation problems only matter for
    // creating or updating, so they must not turn a re-applied file (e.g. a status-only
    // cancellation) into a quarantine.
    const sameAsImported =
      !!row.sourceId && existing.get(row.sourceId) === row.rowHash && duplicateOf === null;
    if (
      sameAsImported &&
      reasons.length > 0 &&
      reasons.every((r) => STATUS_ONLY_TOLERATED.has(r.code))
    ) {
      reasons.length = 0;
    }

    let outcome: PlanOutcome;
    if (reasons.length > 0) outcome = "quarantined";
    else if (duplicateOf !== null) {
      outcome = "duplicate_in_file";
      reasons.push({
        code: "duplicate_in_file",
        message: `Fila idéntica a la fila ${duplicateOf}; se importa una sola vez.`,
      });
    } else if (row.sourceId && existing.has(row.sourceId)) {
      outcome = existing.get(row.sourceId) === row.rowHash ? "already_imported" : "update";
    } else outcome = "new";

    const importable = outcome === "new" || outcome === "already_imported" || outcome === "update";
    let financial: FinancialPlan = "none";
    if (importable && hasAmounts) {
      // Updates always send the amounts; the database compares them with the current evidence.
      if (outcome !== "update" && row.sourceId && recordedSummaries.has(row.sourceId))
        financial = "already_recorded";
      else financial = currency ? "ready" : "pending_currency";
    }

    if (!items && roomType) {
      items = [
        {
          roomTypeId: roomType.id,
          roomTypeName: roomType.name,
          roomId: null,
          roomCode: null,
          sourceLabel: null,
          adults: row.adults ?? 0,
          children: row.children ?? 0,
        },
      ];
    }
    const first = items?.[0];
    const booking: BookingProposal | null = statusOnly
      ? {
          fullName: row.fullName ?? "",
          email: row.email,
          phone: row.phone,
          status: row.status!,
          roomTypeId: "",
          roomTypeName: "",
          arrival: row.arrival!,
          departure: row.departure!,
          adults: row.adults ?? 0,
          children: row.children ?? 0,
          notes: bookingNotes(row),
          items: [],
          autoSplit: false,
          statusOnly: true,
        }
      : items &&
          first &&
          row.status &&
          row.arrival &&
          row.departure &&
          row.fullName &&
          outcome !== "quarantined"
        ? {
            fullName: row.fullName,
            email: row.email,
            phone: row.phone,
            status: row.status,
            roomTypeId: first.roomTypeId,
            roomTypeName: first.roomTypeName,
            arrival: row.arrival,
            departure: row.departure,
            adults: row.adults ?? 0,
            children: row.children ?? 0,
            notes:
              roomResolution.kind === "resolved"
                ? roomBookingNotes(row, items.length)
                : bookingNotes(row),
            items,
            autoSplit,
          }
        : null;

    const before =
      outcome === "update" && row.sourceId ? input.current?.get(row.sourceId) : undefined;
    const diff =
      before && booking
        ? diffUpdate(before, booking, financial === "ready" ? summary : null, roomTypes, currency)
        : [];
    if (before?.localModified) {
      reasons.push({
        code: "local_modification",
        message: "Modificada localmente; Cloudbeds prevalece.",
      });
    }
    if (booking && warnings.length > 0 && (outcome === "new" || outcome === "update")) {
      // Non-blocking: shown in the preview and recorded with the row by the database.
      booking.warnings = warnings;
      reasons.push(...warnings);
    }

    return {
      row,
      outcome,
      reasons,
      booking,
      financial,
      summary: financial === "ready" ? summary : null,
      diff,
    };
  });

  const counts: PlanCounts = {
    rows: planned.length,
    new: planned.filter((p) => p.outcome === "new").length,
    alreadyImported: planned.filter((p) => p.outcome === "already_imported").length,
    changed: planned.filter((p) => p.outcome === "changed_since_import").length,
    updates: planned.filter((p) => p.outcome === "update").length,
    duplicates: planned.filter((p) => p.outcome === "duplicate_in_file").length,
    quarantined: planned.filter((p) => p.outcome === "quarantined").length,
    financialReady: planned.filter((p) => p.financial === "ready").length,
    financialPendingCurrency: planned.filter((p) => p.financial === "pending_currency").length,
    withRooms: planned.filter(
      (p) =>
        (p.outcome === "new" || p.outcome === "already_imported" || p.outcome === "update") &&
        !!p.booking?.items.some((i) => i.roomId !== null),
    ).length,
  };

  const withSummary = planned.filter((p) => p.summary);
  const totals: CurrencyTotals | null = currency
    ? {
        currency: currency.currency,
        scale: currency.scale,
        totalMinor: sumMinor(withSummary.map((p) => p.summary!.totalMinor)),
        paidMinor: sumMinor(withSummary.map((p) => p.summary!.paidMinor)),
        reportedBalanceMinor: sumMinor(withSummary.map((p) => p.summary!.reportedBalanceMinor)),
        rows: withSummary.length,
      }
    : null;

  const categories: CategorySummary[] = [...categoryCounts.entries()]
    .map(([key, { label, rows: n }]) => ({
      key,
      label,
      rows: n,
      resolution: resolveCategory(label, roomTypes, categoryMap),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "es"));

  const latestBookedOn = rows.reduce<LocalDate | null>(
    (latest, r) => (r.bookedOn && (!latest || r.bookedOn > latest) ? r.bookedOn : latest),
    null,
  );

  return { rows: planned, counts, categories, currency, totals, latestBookedOn };
}

const sourceDate = (d: LocalDate | null) => (d ? d.split("-").reverse().join("/") : "—");

/** Exact minor units -> plain decimal text (no rounding, no grouping). */
export function formatMinor(minor: string | null, scale: number): string {
  if (minor === null) return "—";
  const negative = minor.startsWith("-");
  const digits = (negative ? minor.slice(1) : minor).padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = scale > 0 ? `.${digits.slice(digits.length - scale)}` : "";
  return `${negative ? "-" : ""}${whole}${fraction}`;
}

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");

/**
 * Cloudbeds-owned fields an update would change, as Spanish before -> after text. Informational:
 * the database computes the authoritative change record at apply time.
 */
export function diffUpdate(
  before: ReservationSnapshot,
  booking: BookingProposal,
  summary: ImportSummaryProposal | null,
  roomTypes: PlanRoomType[],
  currency: ConfirmedCurrency | null,
): FieldChange[] {
  const changes: FieldChange[] = [];
  if (before.status !== booking.status) {
    changes.push({
      field: "status",
      label: "Estado",
      before: STATUS_LABELS[before.status],
      after: STATUS_LABELS[booking.status],
    });
  }
  if (booking.statusOnly) {
    // Only the status changes; existing stays are kept as history with their rooms released.
    if (before.rooms.length > 0) {
      changes.push({
        field: "rooms",
        label: "Habitaciones",
        before: before.rooms.join(", "),
        after: "liberadas (se conservan como historial)",
      });
    }
  }
  if (
    !booking.statusOnly &&
    (before.arrival !== booking.arrival || before.departure !== booking.departure)
  ) {
    changes.push({
      field: "dates",
      label: "Fechas",
      before: `${sourceDate(before.arrival)} – ${sourceDate(before.departure)}`,
      after: `${sourceDate(booking.arrival)} – ${sourceDate(booking.departure)}`,
    });
  }
  const codeOf = new Map(roomTypes.map((t) => [t.id, t.code]));
  const afterRooms = booking.items.map((i) => i.roomCode ?? codeOf.get(i.roomTypeId) ?? "?");
  if (!booking.statusOnly && !sameSet(before.rooms, afterRooms)) {
    changes.push({
      field: "rooms",
      label: "Habitaciones",
      before: before.rooms.join(", ") || "—",
      after: afterRooms.join(", "),
    });
  }
  if (
    !booking.statusOnly &&
    (before.adults !== booking.adults || before.children !== booking.children)
  ) {
    changes.push({
      field: "guests",
      label: "Huéspedes",
      before: `${before.adults} adultos, ${before.children} niños`,
      after: `${booking.adults} adultos, ${booking.children} niños`,
    });
  }
  if (
    !booking.statusOnly &&
    (before.guestName !== booking.fullName ||
      (before.email ?? null) !== (booking.email ?? null) ||
      (before.phone ?? null) !== (booking.phone ?? null))
  ) {
    const who = (n: string | null, e: string | null, p: string | null) =>
      [n, e, p].filter((v) => v).join(" · ") || "—";
    changes.push({
      field: "guest",
      label: "Contacto",
      before: who(before.guestName, before.email, before.phone),
      after: who(booking.fullName, booking.email, booking.phone),
    });
  }
  if (summary && currency) {
    const prev = before.amounts;
    if (
      !prev ||
      prev.totalMinor !== summary.totalMinor ||
      prev.paidMinor !== summary.paidMinor ||
      prev.balanceMinor !== summary.reportedBalanceMinor
    ) {
      const fmt = (t: string | null, p: string | null, b: string | null) =>
        `total ${formatMinor(t, currency.scale)} · pagado ${formatMinor(p, currency.scale)} · saldo ${formatMinor(b, currency.scale)}`;
      changes.push({
        field: "amounts",
        label: `Montos (${currency.currency})`,
        before: prev ? fmt(prev.totalMinor, prev.paidMinor, prev.balanceMinor) : "sin registro",
        after: fmt(summary.totalMinor, summary.paidMinor, summary.reportedBalanceMinor),
      });
    }
  }
  return changes;
}

/** The JSON batch the database applies. Quarantined rows are recorded, never created. */
export function toApplyPayload(
  plan: ImportPlan,
  file: { name: string; sha256: string; exportDate?: LocalDate | null },
) {
  return {
    file_name: file.name,
    file_sha256: file.sha256,
    confirmed_currency: plan.currency?.currency ?? null,
    latest_booked_on: plan.latestBookedOn,
    export_date: file.exportDate ?? null,
    rows: plan.rows.map((p) => {
      const ready =
        p.outcome === "new" || p.outcome === "already_imported" || p.outcome === "update";
      return {
        row_number: p.row.rowNumber,
        source_id: p.row.sourceId,
        row_hash: p.row.rowHash,
        outcome: ready
          ? "ready"
          : p.outcome === "duplicate_in_file"
            ? "duplicate_in_file"
            : "quarantined",
        reasons: ready ? [] : p.reasons,
        source_data: p.row.text,
        booking:
          ready && p.booking
            ? {
                full_name: p.booking.fullName,
                email: p.booking.email,
                phone: p.booking.phone,
                status: p.booking.status,
                room_type_id: p.booking.roomTypeId,
                arrival: p.booking.arrival,
                departure: p.booking.departure,
                adults: p.booking.adults,
                children: p.booking.children,
                notes: p.booking.notes,
                items: p.booking.items.map((i) => ({
                  room_type_id: i.roomTypeId,
                  room_id: i.roomId,
                  adults: i.adults,
                  children: i.children,
                })),
                status_only: p.booking.statusOnly ?? false,
                source_category: p.row.category,
                source_rooms: p.row.text.rooms ?? null,
                warnings: p.booking.warnings ?? [],
              }
            : null,
        financial: ready ? p.financial : "none",
        summary: p.summary
          ? {
              source_status: p.summary.sourceStatus,
              total_minor: p.summary.totalMinor,
              paid_minor: p.summary.paidMinor,
              reported_balance_minor: p.summary.reportedBalanceMinor,
            }
          : null,
      };
    }),
  };
}
