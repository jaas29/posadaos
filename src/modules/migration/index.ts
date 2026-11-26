// Import module public interface (P16): Cloudbeds reservation-report preview, atomic
// idempotent apply, batch history and imported-summary reconciliation listing.
// Reservations are created by the reservation module's SQL (private.import_booking) and
// financial evidence by the finance module's import_summary operation, both inside
// public.import_apply_batch's single transaction. Reconciliation calls the finance
// module's reconcileImportSummary. Nothing here posts ledger entries itself.
import readXlsxFile from "read-excel-file/node";
import { z } from "zod";
import type { Actor } from "@/contracts/access";
import { isLocalDate, type LocalDate } from "@/contracts/dates";
import type { ReservationStatus } from "@/contracts/reservations";
import type { OperationResult } from "@/contracts/result";
import { createFinanceService, type ImportSummaryListItem } from "@/modules/finance";
import { listRoomTypes } from "@/modules/property";
import { mapReservationError } from "@/modules/reservations";
import type { Json } from "@/platform/supabase/database.types";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { parseCloudbedsSheet, type RawCell } from "./cloudbeds";
import {
  buildImportPlan,
  toApplyPayload,
  type ConfirmedCurrency,
  type ImportPlan,
  type PlanRoomType,
  type ReservationSnapshot,
} from "./plan";
import { createStagingStorage, MAX_UPLOAD_BYTES } from "./storage";

export * from "./cloudbeds";
export * from "./plan";
export { MAX_UPLOAD_BYTES } from "./storage";

export const IMPORT_SOURCE_SYSTEM = "cloudbeds_reservations_xlsx";
export const IMPORT_PERMISSION = "migration.execute" as const;

export interface ImportOptions {
  /** Owner-confirmed currency code, or null while unconfirmed. */
  currency: string | null;
  categoryMap: Record<string, string>;
  /** Optional owner-confirmed date the file was exported from Cloudbeds (YYYY-MM-DD). */
  exportDate?: string | null;
}

/** Data date of the imported Cloudbeds snapshot shown to staff. */
export interface ImportFreshness {
  /** Export date confirmed by the owner, else the latest booking date in the file. */
  asOf: LocalDate | null;
  confirmed: boolean;
  importedAt: string;
}

export interface ImportPreview {
  token: string;
  fileName: string;
  sha256: string;
  extraHeaders: string[];
  plan: ImportPlan;
  roomTypes: PlanRoomType[];
  currencies: ConfirmedCurrency[];
}

export interface ImportBatchResult {
  batchId: string;
  rowCount: number;
  created: number;
  alreadyImported: number;
  /** Previously imported reservations updated from this newer export. */
  updated: number;
  /** Legacy outcome of batches recorded before updates existed. */
  changedSinceImport: number;
  duplicateInFile: number;
  quarantined: number;
  summariesRecorded: number;
  summariesPendingCurrency: number;
  replayed: boolean;
}

export interface ImportBatchSummary {
  id: string;
  fileName: string;
  fileSha256: string;
  confirmedCurrency: string | null;
  rowCount: number;
  created: number;
  alreadyImported: number;
  updated: number;
  changedSinceImport: number;
  duplicateInFile: number;
  quarantined: number;
  summariesRecorded: number;
  summariesPendingCurrency: number;
  latestBookedOn: string | null;
  exportDate: string | null;
  createdBy: string;
  createdAt: string;
}

export interface ImportRowRecord {
  rowNumber: number;
  sourceId: string | null;
  outcome: string;
  financialOutcome: string;
  reasons: { code: string; message: string }[];
  reservationId: string | null;
  reservationCode: string | null;
  summaryId: string | null;
  sourceData: Record<string, string | null>;
  /** For updated rows: [{field, before, after}] recorded by the database. */
  changes: { field: string; before: unknown; after: unknown }[];
}

export interface ReconcileCandidate extends ImportSummaryListItem {
  reservationCode: string | null;
  guestName: string | null;
}

const denied = (): OperationResult<never> => ({
  status: "denied",
  code: "permission_denied",
  message: "Solo un propietario/a con permiso de migración puede importar datos.",
});

function failure(code: string, message: string): OperationResult<never> {
  const correlationId = crypto.randomUUID();
  return {
    status: "retryable_failure",
    code,
    message: `${message} (referencia ${correlationId.slice(0, 8)})`,
    correlationId,
  };
}

const IMPORT_VALIDATION: Record<string, string> = {
  batch_invalid: "El lote no es válido. Vuelva a cargar el archivo y revise la vista previa.",
  row_invalid: "Una fila del lote no es válida. Vuelva a generar la vista previa.",
  summary_invalid: "Falta la moneda confirmada para registrar los montos importados.",
  currency_not_configured:
    "Esa moneda no está habilitada para este hotel. Configúrela antes de confirmar.",
  export_date_invalid:
    "La fecha de exportación no puede ser futura ni anterior a la última reserva del archivo.",
};

function mapImportError(error: { code: string; message: string; details: string; hint: string }) {
  if (error.code === "PT422" && error.details in IMPORT_VALIDATION) {
    const hint = error.hint && error.hint !== "?" ? ` (fila ${error.hint})` : "";
    return {
      status: "validation" as const,
      code: error.details,
      message: `${IMPORT_VALIDATION[error.details]}${hint}`,
    };
  }
  if (error.code === "PT409" && error.message === "stale_revision") {
    return {
      status: "conflict" as const,
      code: "stale_revision" as const,
      message:
        "Los datos importados cambiaron desde la vista previa. Vuelva a generar la vista previa antes de aplicar.",
    };
  }
  return mapReservationError(error);
}

const batchResultSchema = z.object({
  batch_id: z.string(),
  row_count: z.number().int(),
  created: z.number().int(),
  already_imported: z.number().int(),
  updated: z.number().int(),
  changed_since_import: z.number().int(),
  duplicate_in_file: z.number().int(),
  quarantined: z.number().int(),
  summaries_recorded: z.number().int(),
  summaries_pending_currency: z.number().int(),
  replayed: z.boolean(),
});

/** Reads the first worksheet of an XLSX buffer into raw cells. */
export async function readWorkbookCells(
  bytes: Buffer,
): Promise<{ status: "ok"; cells: RawCell[][] } | { status: "error"; message: string }> {
  try {
    const sheets = await readXlsxFile(bytes);
    const first = sheets[0];
    if (!first) return { status: "error", message: "El archivo no contiene hojas." };
    return { status: "ok", cells: first.data as RawCell[][] };
  } catch {
    return {
      status: "error",
      message: "El archivo no es un libro XLSX válido. Exporte el reporte de reservas como .xlsx.",
    };
  }
}

export function createImportService(client: AppSupabaseClient, actor: Actor) {
  const propertyId = actor.property.id;
  const storage = createStagingStorage(client, propertyId, actor.userId);
  const finance = createFinanceService(client, actor);
  const allowed = () => actor.permissions.has(IMPORT_PERMISSION);

  async function stage(
    fileName: string,
    bytes: Buffer,
  ): Promise<OperationResult<{ token: string }>> {
    if (!allowed()) return denied();
    if (!/\.xlsx$/i.test(fileName)) {
      return {
        status: "validation",
        code: "file_type_invalid",
        message: "Seleccione un archivo .xlsx exportado desde Cloudbeds.",
        field: "archivo",
      };
    }
    if (bytes.length === 0 || bytes.length > MAX_UPLOAD_BYTES) {
      return {
        status: "validation",
        code: "file_size_invalid",
        message: "El archivo está vacío o supera 1 MB.",
        field: "archivo",
      };
    }
    const workbook = await readWorkbookCells(bytes);
    if (workbook.status !== "ok") {
      return {
        status: "validation",
        code: "file_invalid",
        message: workbook.message,
        field: "archivo",
      };
    }
    const parsed = parseCloudbedsSheet(workbook.cells);
    if (parsed.status !== "ok") {
      return { status: "validation", code: parsed.code, message: parsed.message, field: "archivo" };
    }
    try {
      const staged = await storage.stage(fileName, bytes);
      return { status: "ok", data: { token: staged.token } };
    } catch {
      return failure("upload_unavailable", "No se pudo guardar el archivo privado.");
    }
  }

  async function existingState(sourceIds: string[]) {
    const existing = new Map<string, string>();
    const recorded = new Set<string>();
    for (let i = 0; i < sourceIds.length; i += 200) {
      const chunk = sourceIds.slice(i, i + 200);
      const [links, rows] = await Promise.all([
        client
          .from("import_reservation_links")
          .select("source_id, row_hash")
          .eq("property_id", propertyId)
          .eq("source_system", IMPORT_SOURCE_SYSTEM)
          .in("source_id", chunk),
        client
          .from("import_rows")
          .select("source_id")
          .eq("property_id", propertyId)
          .in("financial_outcome", ["recorded"])
          .in("source_id", chunk),
      ]);
      if (links.error || rows.error) return null;
      for (const l of links.data) existing.set(l.source_id, l.row_hash);
      for (const r of rows.data) if (r.source_id) recorded.add(r.source_id);
    }
    return { existing, recorded };
  }

  /** Current Cloudbeds-owned facts of imported reservations, keyed by source id. */
  async function currentSnapshots(
    sourceIds: string[],
  ): Promise<Map<string, ReservationSnapshot> | null> {
    const result = new Map<string, ReservationSnapshot>();
    for (let i = 0; i < sourceIds.length; i += 100) {
      const chunk = sourceIds.slice(i, i + 100);
      const links = await client
        .from("import_reservation_links")
        .select(
          "source_id, reservation_id, reservation_revision, reservations(revision, status, guests!reservations_primary_guest_id_property_id_fkey(full_name, email, phone), stay_items(arrival, departure, adults, children, removed_at, room_types(code), room_assignments(released_at, rooms(code, sort_order))))",
        )
        .eq("property_id", propertyId)
        .eq("source_system", IMPORT_SOURCE_SYSTEM)
        .in("source_id", chunk);
      if (links.error) return null;
      const rows = links.data as unknown as SnapshotLink[];
      const summaries = await client
        .from("finance_import_summaries")
        .select("reservation_id, total_minor, paid_minor, reported_balance_minor, created_at")
        .eq("property_id", propertyId)
        .eq("source", IMPORT_SOURCE_SYSTEM)
        .is("superseded_by", null)
        .in(
          "reservation_id",
          rows.map((l) => l.reservation_id),
        );
      if (summaries.error) return null;
      const reservationOf = new Map(rows.map((l) => [l.source_id, l.reservation_id]));
      for (const link of rows) {
        const r = link.reservations;
        if (!r) continue;
        const items = r.stay_items.filter((s) => !s.removed_at);
        const rooms = items.map((s) => {
          const active = s.room_assignments.find((a) => !a.released_at && a.rooms);
          return active?.rooms?.code ?? s.room_types?.code ?? "?";
        });
        const arrivals = items.map((s) => s.arrival).sort();
        const departures = items.map((s) => s.departure).sort();
        const summary = summaries.data
          .filter((s) => s.reservation_id === reservationOf.get(link.source_id))
          .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
        result.set(link.source_id, {
          status: r.status,
          arrival: (arrivals[0] as LocalDate) ?? null,
          departure: (departures[departures.length - 1] as LocalDate) ?? null,
          rooms,
          adults: items.reduce((n, s) => n + s.adults, 0),
          children: items.reduce((n, s) => n + s.children, 0),
          guestName: r.guests?.full_name ?? null,
          email: r.guests?.email ?? null,
          phone: r.guests?.phone ?? null,
          amounts: summary
            ? {
                totalMinor: summary.total_minor,
                paidMinor: summary.paid_minor,
                balanceMinor: summary.reported_balance_minor,
              }
            : null,
          localModified: r.revision !== (link.reservation_revision ?? 1),
        });
      }
    }
    return result;
  }

  async function preview(
    token: string,
    options: ImportOptions,
  ): Promise<OperationResult<ImportPreview>> {
    if (!allowed()) return denied();
    let staged;
    try {
      staged = await storage.read(token);
    } catch {
      return failure("upload_unavailable", "No se pudo leer el archivo privado.");
    }
    if (!staged) {
      return {
        status: "not_found",
        code: "upload_expired",
        message: "La carga expiró o no existe. Vuelva a subir el archivo.",
      };
    }
    const workbook = await readWorkbookCells(staged.bytes);
    if (workbook.status !== "ok") {
      return { status: "validation", code: "file_invalid", message: workbook.message };
    }
    const parsed = parseCloudbedsSheet(workbook.cells);
    if (parsed.status !== "ok") {
      return { status: "validation", code: parsed.code, message: parsed.message };
    }
    const [currencies, roomTypes] = await Promise.all([
      finance.listCurrencies(),
      listRoomTypes(client, propertyId).catch(() => null),
    ]);
    if (!currencies || !roomTypes) {
      return failure("configuration_unavailable", "No se pudo leer la configuración del hotel.");
    }
    let currency: ConfirmedCurrency | null = null;
    if (options.currency) {
      currency = currencies.find((c) => c.currency === options.currency) ?? null;
      if (!currency) {
        return {
          status: "validation",
          code: "currency_not_configured",
          message: "Esa moneda no está habilitada para este hotel.",
          field: "moneda",
        };
      }
    }
    const ids = [...new Set(parsed.rows.map((r) => r.sourceId).filter((v): v is string => !!v))];
    const state = await existingState(ids);
    if (!state)
      return failure("lineage_unavailable", "No se pudo consultar importaciones previas.");
    const changedIds = parsed.rows
      .filter(
        (r) =>
          r.sourceId &&
          state.existing.has(r.sourceId) &&
          state.existing.get(r.sourceId) !== r.rowHash,
      )
      .map((r) => r.sourceId!);
    const current = await currentSnapshots([...new Set(changedIds)]);
    if (!current)
      return failure(
        "lineage_unavailable",
        "No se pudieron leer las reservas que se actualizarían.",
      );
    const types: PlanRoomType[] = roomTypes.map((t) => ({
      id: t.id,
      code: t.code,
      name: t.name,
      maxOccupancy: t.maxOccupancy,
      rooms: t.rooms,
    }));
    const plan = buildImportPlan({
      rows: parsed.rows,
      roomTypes: types,
      categoryMap: options.categoryMap,
      existing: state.existing,
      recordedSummaries: state.recorded,
      currency,
      current,
    });
    return {
      status: "ok",
      data: {
        token,
        fileName: staged.fileName,
        sha256: staged.sha256,
        extraHeaders: parsed.extraHeaders,
        plan,
        roomTypes: types,
        currencies: currencies.map((c) => ({ currency: c.currency, scale: c.scale })),
      },
    };
  }

  /** Atomic, idempotent apply of the recomputed preview plan. */
  async function apply(
    token: string,
    options: ImportOptions,
    idempotencyKey: string,
  ): Promise<OperationResult<ImportBatchResult>> {
    if (!allowed()) return denied();
    if (idempotencyKey.length < 8 || idempotencyKey.length > 200) {
      return {
        status: "validation",
        code: "idempotency_key_invalid",
        message: "Recargue la vista previa para obtener un identificador válido.",
      };
    }
    const previous = await findBatchByKey(idempotencyKey);
    if (previous) {
      await storage.discard(token).catch(() => {});
      return { status: "ok", data: { ...previous, replayed: true } };
    }
    const built = await preview(token, options);
    if (built.status !== "ok") return built;
    const exportDate = options.exportDate ?? null;
    if (exportDate !== null && !isLocalDate(exportDate)) {
      return {
        status: "validation",
        code: "export_date_invalid",
        message: IMPORT_VALIDATION.export_date_invalid!,
        field: "fecha_exportacion",
      };
    }
    const payload = toApplyPayload(built.data.plan, {
      name: built.data.fileName,
      sha256: built.data.sha256,
      exportDate,
    });
    const { data, error } = await client.rpc("import_apply_batch", {
      p_property_id: propertyId,
      p_idempotency_key: idempotencyKey,
      p_batch: payload as unknown as Json,
    });
    if (error) return mapImportError(error);
    const parsed = batchResultSchema.safeParse(data);
    if (!parsed.success)
      return failure("unexpected_response", "Respuesta inesperada del servidor.");
    // The batch is already committed. A failed cleanup must not hide success;
    // replay retries it, and expiry maintenance handles abandoned uploads.
    await storage.discard(token).catch(() => {});
    const r = parsed.data;
    return {
      status: "ok",
      data: {
        batchId: r.batch_id,
        rowCount: r.row_count,
        created: r.created,
        alreadyImported: r.already_imported,
        updated: r.updated,
        changedSinceImport: r.changed_since_import,
        duplicateInFile: r.duplicate_in_file,
        quarantined: r.quarantined,
        summariesRecorded: r.summaries_recorded,
        summariesPendingCurrency: r.summaries_pending_currency,
        replayed: r.replayed,
      },
    };
  }

  const batchColumns =
    "id, file_name, file_sha256, confirmed_currency, row_count, created_count, existing_count, updated_count, changed_count, duplicate_count, quarantined_count, summary_recorded_count, summary_pending_currency_count, latest_booked_on, export_date, created_by, created_at";

  type BatchRow = {
    id: string;
    file_name: string;
    file_sha256: string;
    confirmed_currency: string | null;
    row_count: number;
    created_count: number;
    existing_count: number;
    updated_count: number;
    changed_count: number;
    duplicate_count: number;
    quarantined_count: number;
    summary_recorded_count: number;
    summary_pending_currency_count: number;
    latest_booked_on: string | null;
    export_date: string | null;
    created_by: string;
    created_at: string;
  };
  const toBatch = (b: BatchRow): ImportBatchSummary => ({
    id: b.id,
    fileName: b.file_name,
    fileSha256: b.file_sha256,
    confirmedCurrency: b.confirmed_currency,
    rowCount: b.row_count,
    created: b.created_count,
    alreadyImported: b.existing_count,
    updated: b.updated_count,
    changedSinceImport: b.changed_count,
    duplicateInFile: b.duplicate_count,
    quarantined: b.quarantined_count,
    summariesRecorded: b.summary_recorded_count,
    summariesPendingCurrency: b.summary_pending_currency_count,
    latestBookedOn: b.latest_booked_on,
    exportDate: b.export_date,
    createdBy: b.created_by,
    createdAt: b.created_at,
  });

  async function findBatchByKey(key: string): Promise<Omit<ImportBatchResult, "replayed"> | null> {
    const { data } = await client
      .from("import_batches")
      .select(batchColumns)
      .eq("property_id", propertyId)
      .eq("idempotency_key", key)
      .maybeSingle();
    if (!data) return null;
    const b = toBatch(data);
    return {
      batchId: b.id,
      rowCount: b.rowCount,
      created: b.created,
      alreadyImported: b.alreadyImported,
      updated: b.updated,
      changedSinceImport: b.changedSinceImport,
      duplicateInFile: b.duplicateInFile,
      quarantined: b.quarantined,
      summariesRecorded: b.summariesRecorded,
      summariesPendingCurrency: b.summariesPendingCurrency,
    };
  }

  async function listBatches(limit = 50): Promise<OperationResult<ImportBatchSummary[]>> {
    if (!allowed()) return denied();
    const { data, error } = await client
      .from("import_batches")
      .select(batchColumns)
      .eq("property_id", propertyId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error)
      return failure("batches_unavailable", "No se pudo leer el historial de importación.");
    return { status: "ok", data: data.map(toBatch) };
  }

  async function getBatch(
    batchId: string,
  ): Promise<OperationResult<{ batch: ImportBatchSummary; rows: ImportRowRecord[] }>> {
    if (!allowed()) return denied();
    if (!z.uuid().safeParse(batchId).success) {
      return { status: "not_found", code: "batch_not_found", message: "El lote no existe." };
    }
    const [batch, rows] = await Promise.all([
      client
        .from("import_batches")
        .select(batchColumns)
        .eq("property_id", propertyId)
        .eq("id", batchId)
        .maybeSingle(),
      client
        .from("import_rows")
        .select(
          "row_number, source_id, outcome, financial_outcome, reasons, reservation_id, reservation_code, summary_id, source_data, changes",
        )
        .eq("property_id", propertyId)
        .eq("batch_id", batchId)
        .order("row_number"),
    ]);
    if (batch.error || rows.error) {
      return failure("batch_unavailable", "No se pudo leer el lote de importación.");
    }
    if (!batch.data)
      return { status: "not_found", code: "batch_not_found", message: "El lote no existe." };
    return {
      status: "ok",
      data: {
        batch: toBatch(batch.data),
        rows: rows.data.map((r) => ({
          rowNumber: r.row_number,
          sourceId: r.source_id,
          outcome: r.outcome,
          financialOutcome: r.financial_outcome,
          reasons: (r.reasons as { code: string; message: string }[]) ?? [],
          reservationId: r.reservation_id,
          reservationCode: r.reservation_code,
          summaryId: r.summary_id,
          sourceData: (r.source_data as Record<string, string | null>) ?? {},
          changes: (r.changes as { field: string; before: unknown; after: unknown }[]) ?? [],
        })),
      },
    };
  }

  /** Imported summaries still awaiting the owner's explicit reconciliation. */
  async function listReconcileCandidates(): Promise<OperationResult<ReconcileCandidate[]>> {
    if (!allowed()) return denied();
    const summaries = await finance.listImportSummaries({
      source: IMPORT_SOURCE_SYSTEM,
      onlyUnreconciled: true,
      limit: 500,
    });
    if (summaries.status !== "ok") return summaries;
    const ids = summaries.data.map((s) => s.id);
    const details = new Map<string, { code: string | null; name: string | null }>();
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await client
        .from("import_rows")
        .select("summary_id, reservation_code, source_data")
        .eq("property_id", propertyId)
        .in("summary_id", ids.slice(i, i + 200));
      if (error) return failure("rows_unavailable", "No se pudo leer el detalle importado.");
      for (const r of data) {
        const source = (r.source_data ?? {}) as Record<string, string | null>;
        if (r.summary_id)
          details.set(r.summary_id, { code: r.reservation_code, name: source.name ?? null });
      }
    }
    return {
      status: "ok",
      data: summaries.data.map((s) => ({
        ...s,
        reservationCode: details.get(s.id)?.code ?? null,
        guestName: details.get(s.id)?.name ?? null,
      })),
    };
  }

  return { stage, preview, apply, listBatches, getBatch, listReconcileCandidates, finance };
}

type SnapshotLink = {
  source_id: string;
  reservation_id: string;
  reservation_revision: number | null;
  reservations: {
    revision: number;
    status: ReservationStatus;
    guests: { full_name: string; email: string | null; phone: string | null } | null;
    stay_items: {
      arrival: string;
      departure: string;
      adults: number;
      children: number;
      removed_at: string | null;
      room_types: { code: string } | null;
      room_assignments: {
        released_at: string | null;
        rooms: { code: string; sort_order: number } | null;
      }[];
    }[];
  } | null;
};

const freshnessSchema = z
  .object({
    as_of: z.string().nullable(),
    confirmed: z.boolean(),
    imported_at: z.string(),
  })
  .nullable();

/**
 * Data date of the latest imported Cloudbeds snapshot (any staff who can view reservations).
 * `null` data = the property has no import.
 */
export async function getImportFreshness(
  client: AppSupabaseClient,
  propertyId: string,
): Promise<OperationResult<ImportFreshness | null>> {
  let response;
  try {
    response = await client.rpc("import_data_freshness", { p_property_id: propertyId });
  } catch {
    return failure("freshness_unavailable", "No se pudo leer la fecha de los datos importados.");
  }
  const { data, error } = response;
  if (error) return mapReservationError(error);
  const parsed = freshnessSchema.safeParse(data);
  if (!parsed.success) return failure("unexpected_response", "Respuesta inesperada del servidor.");
  if (!parsed.data) return { status: "ok", data: null };
  const asOf = parsed.data.as_of && isLocalDate(parsed.data.as_of) ? parsed.data.as_of : null;
  return {
    status: "ok",
    data: { asOf, confirmed: parsed.data.confirmed, importedAt: parsed.data.imported_at },
  };
}

export type ImportService = ReturnType<typeof createImportService>;
