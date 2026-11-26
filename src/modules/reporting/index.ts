// Reporting module public interface (ARCHITECTURE §6: getOperationalSummary,
// getMetricReport, exportReport). Read-only: the database function
// public.read_report_facts enforces reports.owner and returns recorded facts; all
// figures are computed by the pure ./calculate.ts with definitions in ./definitions.ts
// and docs/REPORTS.md. P18's assistant may call ReportingReadService to explain figures;
// nothing here writes business data.
import type { Actor } from "@/contracts/access";
import { addDays, isLocalDate, nightsBetween, type LocalDate } from "@/contracts/dates";
import type { FailedResult, OperationResult } from "@/contracts/result";
import { authorize } from "@/modules/access";
import { readInventorySource } from "@/modules/cloudbeds/source";
import { mapReservationError } from "@/modules/reservations";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { computeReport, type MetricReport, type OperationalSummary } from "./calculate";
import { exportCsv, type ExportKind } from "./csv";
import { getMetricDefinition, type MetricDefinition, type MetricId } from "./definitions";
import { reportFactsSchema, type ReportFacts } from "./facts";

export * from "./calculate";
export * from "./definitions";
export * from "./format";
export { EXPORT_KINDS, csvCell, exportCsv, type ExportKind } from "./csv";
export {
  READINESS_STATES,
  reportFactsSchema,
  type ReadinessState,
  type ReportFacts,
} from "./facts";

export const MAX_REPORT_NIGHTS = 366;

/** Property-local nights [from, to); `on` is the operational date. */
export interface ReportQuery {
  from: LocalDate;
  to: LocalDate;
  on: LocalDate;
}

export interface ReportExport {
  filename: string;
  contentType: "text/csv; charset=utf-8";
  body: string;
}

/** Read-only surface for P18: calculated figures plus their documented definitions. */
export interface ReportingReadService {
  getMetricReport(query: ReportQuery): Promise<OperationResult<MetricReport>>;
  getOperationalSummary(on: LocalDate): Promise<OperationResult<OperationalSummary>>;
  explainMetric(id: MetricId): MetricDefinition;
}

function invalid(message: string, field?: string): FailedResult {
  return { status: "validation", code: "report_range_invalid", message, field };
}

/** Converts the inclusive "desde/hasta" form values into a validated [from, to) query. */
export function parseReportQuery(input: {
  desde?: string | null;
  hasta?: string | null;
  fecha?: string | null;
}): OperationResult<ReportQuery> {
  const { desde, hasta, fecha } = input;
  if (!desde || !isLocalDate(desde)) return invalid("Indique una fecha «desde» válida.", "desde");
  if (!hasta || !isLocalDate(hasta)) return invalid("Indique una fecha «hasta» válida.", "hasta");
  if (!fecha || !isLocalDate(fecha)) return invalid("Indique una fecha operativa válida.", "fecha");
  if (hasta < desde) return invalid("«Hasta» no puede ser anterior a «desde».", "hasta");
  const to = addDays(hasta, 1);
  if (nightsBetween(desde, to) > MAX_REPORT_NIGHTS) {
    return invalid(`El rango no puede superar ${MAX_REPORT_NIGHTS} noches.`, "hasta");
  }
  return { status: "ok", data: { from: desde, to, on: fecha } };
}

/** Default range: the current property-local calendar month; operational date = today. */
export function defaultReportQuery(today: LocalDate): ReportQuery {
  const from = `${today.slice(0, 8)}01` as LocalDate;
  const [y, m] = today.split("-").map(Number) as [number, number];
  const next = (
    m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`
  ) as LocalDate;
  return { from, to: next, on: today };
}

function unexpected(): FailedResult {
  const correlationId = crypto.randomUUID();
  console.error("[reporting] unexpected response", { correlationId });
  return {
    status: "retryable_failure",
    code: "unexpected_response",
    message: `No se pudo calcular el reporte. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

const DENIED: FailedResult = {
  status: "denied",
  code: "permission_denied",
  message: "Su rol no tiene acceso a los reportes del propietario en este hotel.",
};

export function createReportingService(client: AppSupabaseClient, actor: Actor) {
  const propertyId = actor.property.id;

  async function readFacts(query: ReportQuery): Promise<OperationResult<ReportFacts>> {
    if (!authorize(actor, "reports.owner")) return DENIED;
    if (query.to <= query.from || nightsBetween(query.from, query.to) > MAX_REPORT_NIGHTS) {
      return invalid(`El rango debe tener entre 1 y ${MAX_REPORT_NIGHTS} noches.`);
    }
    const { data, error } = await client.rpc("read_report_facts", {
      p_property_id: propertyId,
      p_from: query.from,
      p_to: query.to,
      p_on: query.on,
    });
    if (error) {
      if (error.code === "PT422") return invalid("Revise el rango de fechas del reporte.");
      return mapReservationError(error);
    }
    const parsed = reportFactsSchema.safeParse(data);
    if (!parsed.success) return unexpected();
    return { status: "ok", data: parsed.data };
  }

  async function getMetricReport(query: ReportQuery): Promise<OperationResult<MetricReport>> {
    const facts = await readFacts(query);
    if (facts.status !== "ok") return facts;
    const source = await readInventorySource(client, propertyId);
    if (source.status !== "ok") return source;
    return {
      status: "ok",
      data: { ...computeReport(facts.data), inventorySource: source.data.mode },
    };
  }

  async function getOperationalSummary(
    on: LocalDate,
  ): Promise<OperationResult<OperationalSummary>> {
    const report = await getMetricReport({ from: on, to: addDays(on, 1), on });
    if (report.status !== "ok") return report;
    return { status: "ok", data: report.data.operational };
  }

  async function exportReport(
    kind: ExportKind,
    query: ReportQuery,
  ): Promise<OperationResult<ReportExport>> {
    const report = await getMetricReport(query);
    if (report.status !== "ok") return report;
    const last = addDays(query.to, -1);
    return {
      status: "ok",
      data: {
        filename: `reporte-${kind}-${actor.property.slug}-local-${report.data.inventorySource}-${query.from}-a-${last}.csv`,
        contentType: "text/csv; charset=utf-8",
        body: exportCsv(report.data, kind),
      },
    };
  }

  return {
    getMetricReport,
    getOperationalSummary,
    exportReport,
    explainMetric: getMetricDefinition,
  } satisfies ReportingReadService & { exportReport: typeof exportReport };
}

export type ReportingService = ReturnType<typeof createReportingService>;
