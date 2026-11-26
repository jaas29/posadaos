// Finance module public interface (P07): per-stay folios, append-only ledger entries,
// reversals, per-currency balances and explicit import reconciliation. Every write goes
// through the canonical finance_mutate / finance_reconcile_import database functions, which
// lock reservation then folios, recheck permissions and record actor, time and reason.
// Real provider collection/refunds are P08; nothing here calls a payment provider.
import { z } from "zod";
import type { Actor } from "@/contracts/access";
import type {
  FinanceImportReconciliationService,
  FinanceReadService,
  ReconcileImportSummaryInput,
  ReconcileImportSummaryResult,
  ReservationFinancialSummary,
} from "@/contracts/finance";
import type { FailedResult, OperationResult } from "@/contracts/result";
import type { Json } from "@/platform/supabase/database.types";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { mapFinanceError } from "./errors";
import { defaultScale } from "./format";
import type { EntryKind } from "./ledger";
import {
  importSummarySchema,
  invalid,
  openFolioSchema,
  postEntrySchema,
  reconcileSchema,
  reverseEntrySchema,
  signedAmount,
  type ImportSummaryInput,
  type OpenFolioInput,
  type PaymentMethod,
  type PostEntryInput,
  type ReverseEntryInput,
} from "./validation";

export * from "./ledger";
export * from "./permissions";
export * from "./validation";
export { formatFinanceMoney, minorUnitExample, defaultScale } from "./format";
export { mapFinanceError } from "./errors";

const MINOR = z.string().regex(/^-?(0|[1-9]\d*)$/);

export interface FinanceEntry {
  id: string;
  kind: EntryKind;
  amountMinor: string;
  currency: string;
  description: string;
  reason: string | null;
  reversesEntryId: string | null;
  source: string;
  sourceReference: string | null;
  paymentMethod: PaymentMethod | null;
  isDeposit: boolean;
  createdBy: string | null;
  occurredAt: string;
}

export interface FolioDetail {
  folioId: string;
  reservationId: string;
  currency: string;
  /** Decimal places from the property's finance currency configuration. */
  scale: number;
  revision: number;
  balanceMinor: string;
  entries: FinanceEntry[];
}

export interface ImportReconciliation {
  id: string;
  folioId: string;
  currency: string;
  openingAmountMinor: string;
  financialEntryId: string | null;
  reason: string;
  confirmedBy: string;
  confirmedAt: string;
}

export interface ImportSummaryEvidence {
  id: string;
  currency: string | null;
  source: string;
  sourceReference: string;
  sourceStatus: string;
  totalMinor: string | null;
  paidMinor: string | null;
  reportedBalanceMinor: string | null;
  createdAt: string;
  reconciliation: ImportReconciliation | null;
}

export interface ImportSummaryListItem extends ImportSummaryEvidence {
  reservationId: string;
}

export interface ListImportSummariesInput {
  /** Source system label used when the evidence was recorded. */
  source: string;
  onlyUnreconciled: boolean;
  limit?: number;
}

export interface FinanceCurrency {
  currency: string;
  scale: number;
}

export interface ReservationFinanceView {
  summary: ReservationFinancialSummary;
  folios: FolioDetail[];
  importSummaries: ImportSummaryEvidence[];
  /** Currencies explicitly enabled for this property; folios can only open in these. */
  currencies: FinanceCurrency[];
  /** Staff names visible to this user, keyed by auth user id (others show a short id). */
  staffNames: Record<string, string>;
}

export interface FinanceMutationResult {
  folioId: string;
  entryId: string | null;
  revision: number;
  replayed: boolean;
}

const summarySchema = z.object({
  reservation_id: z.string(),
  folios: z.array(
    z.object({
      folio_id: z.string(),
      currency: z.string(),
      balance_minor: MINOR,
      revision: z.number().int(),
    }),
  ),
  unreconciled: z.boolean(),
});

const entrySchema = z.object({
  id: z.string(),
  kind: z.enum(["charge", "tax", "payment", "refund", "adjustment", "reversal"]),
  amount_minor: MINOR,
  currency: z.string(),
  description: z.string(),
  reason: z.string().nullable(),
  reverses_entry_id: z.string().nullable(),
  source: z.string(),
  source_reference: z.string().nullable(),
  payment_method: z.enum(["cash", "bank", "external"]).nullable(),
  is_deposit: z.boolean(),
  created_by: z.string().nullable(),
  occurred_at: z.string(),
});

const folioSchema = z.object({
  folio_id: z.string(),
  reservation_id: z.string(),
  currency: z.string(),
  revision: z.number().int(),
  balance_minor: MINOR,
  entries: z.array(entrySchema),
});

const importRow = z.object({
  id: z.string(),
  currency: z.string().nullable(),
  source: z.string(),
  source_reference: z.string(),
  source_status: z.string(),
  total_minor: z.string().nullable(),
  paid_minor: z.string().nullable(),
  reported_balance_minor: z.string().nullable(),
  created_at: z.string(),
});
const reconciliationRow = z.object({
  id: z.string(),
  summary_id: z.string(),
  folio_id: z.string(),
  confirmed_currency: z.string(),
  opening_amount_minor: MINOR,
  financial_entry_id: z.string().nullable(),
  reason: z.string(),
  confirmed_by: z.string(),
  confirmed_at: z.string(),
});

const mutationSchema = z.object({
  folio_id: z.string(),
  entry_id: z.string().optional(),
  revision: z.number().int(),
  replayed: z.boolean(),
});
const reconcileResultSchema = z.object({
  summary_id: z.string(),
  reconciliation_id: z.string(),
  folio_id: z.string(),
  currency: z.string(),
  opening_amount_minor: MINOR,
  financial_entry_id: z.string().nullable(),
  revision: z.number().int(),
  replayed: z.boolean(),
});

function unexpected(): FailedResult {
  const correlationId = crypto.randomUUID();
  console.error("[finance] unexpected response", { correlationId });
  return {
    status: "retryable_failure",
    code: "unexpected_response",
    message: `Respuesta inesperada del servidor de finanzas. El saldo no se puede confirmar (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

const reservationNotFound: FailedResult = {
  status: "not_found",
  code: "reservation_not_found",
  message: "La reserva no existe.",
};

export function createFinanceService(
  client: AppSupabaseClient,
  actor: Actor,
): FinanceReadService &
  FinanceImportReconciliationService & {
    getReservationFinance(reservationId: string): Promise<OperationResult<ReservationFinanceView>>;
    listCurrencies(): Promise<FinanceCurrency[] | null>;
    openFolio(input: OpenFolioInput): Promise<OperationResult<FinanceMutationResult>>;
    postEntry(input: PostEntryInput): Promise<OperationResult<FinanceMutationResult>>;
    reverseEntry(input: ReverseEntryInput): Promise<OperationResult<FinanceMutationResult>>;
    recordImportSummary(
      input: ImportSummaryInput,
    ): Promise<OperationResult<{ evidenceId: string; replayed: boolean }>>;
    listImportSummaries(
      input: ListImportSummariesInput,
    ): Promise<OperationResult<ImportSummaryListItem[]>>;
  } {
  const db = client;
  const propertyId = actor.property.id;

  /** Pure and nonlocking; failures are explicit, never a zero balance. */
  async function getReservationFinancialSummary(
    reservationId: string,
  ): Promise<OperationResult<ReservationFinancialSummary>> {
    if (!z.uuid().safeParse(reservationId).success) return reservationNotFound;
    const { data, error } = await db.rpc("finance_reservation_summary", {
      p_property_id: propertyId,
      p_reservation_id: reservationId,
    });
    if (error) return mapFinanceError(error);
    const parsed = summarySchema.safeParse(data);
    if (!parsed.success) return unexpected();
    return {
      status: "ok",
      data: {
        reservationId: parsed.data.reservation_id,
        folios: parsed.data.folios.map((f) => ({
          folioId: f.folio_id,
          currency: f.currency,
          balanceMinor: f.balance_minor,
          revision: f.revision,
        })),
        unreconciled: parsed.data.unreconciled,
      },
    };
  }

  async function listCurrencies(): Promise<FinanceCurrency[] | null> {
    const { data, error } = await db
      .from("finance_currencies")
      .select("currency, minor_unit_scale")
      .eq("property_id", propertyId)
      .order("currency");
    if (error || !data) return null;
    return data.map((c) => ({ currency: c.currency, scale: c.minor_unit_scale }));
  }

  async function getFolio(folioId: string, scales: Map<string, number>) {
    const { data, error } = await db.rpc("finance_get_folio", {
      p_property_id: propertyId,
      p_folio_id: folioId,
    });
    if (error) return mapFinanceError(error);
    const parsed = folioSchema.safeParse(data);
    if (!parsed.success) return unexpected();
    const f = parsed.data;
    const detail: FolioDetail = {
      folioId: f.folio_id,
      reservationId: f.reservation_id,
      currency: f.currency,
      scale: scales.get(f.currency) ?? defaultScale(f.currency),
      revision: f.revision,
      balanceMinor: f.balance_minor,
      entries: f.entries.map((e) => ({
        id: e.id,
        kind: e.kind,
        amountMinor: e.amount_minor,
        currency: e.currency,
        description: e.description,
        reason: e.reason,
        reversesEntryId: e.reverses_entry_id,
        source: e.source,
        sourceReference: e.source_reference,
        paymentMethod: e.payment_method,
        isDeposit: e.is_deposit,
        createdBy: e.created_by,
        occurredAt: e.occurred_at,
      })),
    };
    return { status: "ok" as const, data: detail };
  }

  async function listImportEvidence(
    reservationId: string,
  ): Promise<ImportSummaryEvidence[] | null> {
    const [summaries, reconciliations] = await Promise.all([
      db
        .from("finance_import_summaries")
        .select(
          "id, currency, source, source_reference, source_status, total_minor, paid_minor, reported_balance_minor, created_at",
        )
        .eq("property_id", propertyId)
        .eq("reservation_id", reservationId)
        .order("created_at"),
      db
        .from("finance_import_reconciliations")
        .select(
          "id, summary_id, folio_id, confirmed_currency, opening_amount_minor::text, financial_entry_id, reason, confirmed_by, confirmed_at",
        )
        .eq("property_id", propertyId)
        .eq("reservation_id", reservationId),
    ]);
    if (summaries.error || reconciliations.error) return null;
    const rows = z.array(importRow).safeParse(summaries.data);
    const recs = z.array(reconciliationRow).safeParse(reconciliations.data);
    if (!rows.success || !recs.success) return null;
    const bySummary = new Map(recs.data.map((r) => [r.summary_id, r]));
    return rows.data.map((s) => {
      const r = bySummary.get(s.id);
      return {
        id: s.id,
        currency: s.currency,
        source: s.source,
        sourceReference: s.source_reference,
        sourceStatus: s.source_status,
        totalMinor: s.total_minor,
        paidMinor: s.paid_minor,
        reportedBalanceMinor: s.reported_balance_minor,
        createdAt: s.created_at,
        reconciliation: r
          ? {
              id: r.id,
              folioId: r.folio_id,
              currency: r.confirmed_currency,
              openingAmountMinor: r.opening_amount_minor,
              financialEntryId: r.financial_entry_id,
              reason: r.reason,
              confirmedBy: r.confirmed_by,
              confirmedAt: r.confirmed_at,
            }
          : null,
      };
    });
  }

  async function staffNames(): Promise<Record<string, string>> {
    // RLS shows the user's own membership, or every membership to members.manage holders.
    const { data } = await db
      .from("memberships")
      .select("user_id, display_name")
      .eq("property_id", propertyId);
    return Object.fromEntries((data ?? []).map((m) => [m.user_id, m.display_name]));
  }

  async function getReservationFinance(
    reservationId: string,
  ): Promise<OperationResult<ReservationFinanceView>> {
    const summary = await getReservationFinancialSummary(reservationId);
    if (summary.status !== "ok") return summary;
    const [currencies, evidence, names] = await Promise.all([
      listCurrencies(),
      listImportEvidence(reservationId),
      staffNames(),
    ]);
    if (!currencies || !evidence) return unexpected();
    const scales = new Map(currencies.map((c) => [c.currency, c.scale]));
    const folios: FolioDetail[] = [];
    for (const f of summary.data.folios) {
      const detail = await getFolio(f.folioId, scales);
      if (detail.status !== "ok") return detail;
      folios.push(detail.data);
    }
    return {
      status: "ok",
      data: {
        summary: summary.data,
        folios,
        importSummaries: evidence,
        currencies,
        staffNames: names,
      },
    };
  }

  async function mutate(
    action: "open" | "post" | "reverse",
    key: string,
    payload: Json,
  ): Promise<OperationResult<FinanceMutationResult>> {
    const { data, error } = await db.rpc("finance_mutate", {
      p_property_id: propertyId,
      p_action: action,
      p_idempotency_key: key,
      p_payload: payload,
    });
    if (error) return mapFinanceError(error);
    const parsed = mutationSchema.safeParse(data);
    if (!parsed.success) return unexpected();
    return {
      status: "ok",
      data: {
        folioId: parsed.data.folio_id,
        entryId: parsed.data.entry_id ?? null,
        revision: parsed.data.revision,
        replayed: parsed.data.replayed,
      },
    };
  }

  async function openFolio(input: OpenFolioInput) {
    const parsed = openFolioSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    return mutate("open", v.idempotencyKey, {
      reservation_id: v.reservationId,
      currency: v.currency,
    });
  }

  async function postEntry(input: PostEntryInput) {
    const parsed = postEntrySchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const payload: Record<string, Json> = {
      folio_id: v.folioId,
      kind: v.kind,
      amount_minor: signedAmount(v.kind, v.amountMinor, v.direction),
      currency: v.currency,
      description: v.description,
      reason: v.reason,
    };
    if (v.paymentMethod) payload.payment_method = v.paymentMethod;
    if (v.isDeposit) payload.is_deposit = true;
    if (v.sourceReference) payload.source_reference = v.sourceReference;
    return mutate("post", v.idempotencyKey, payload);
  }

  async function reverseEntry(input: ReverseEntryInput) {
    const parsed = reverseEntrySchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    return mutate("reverse", v.idempotencyKey, {
      folio_id: v.folioId,
      entry_id: v.entryId,
      reason: v.reason,
    });
  }

  async function recordImportSummary(
    input: ImportSummaryInput,
  ): Promise<OperationResult<{ evidenceId: string; replayed: boolean }>> {
    const parsed = importSummarySchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const { data, error } = await db.rpc("finance_mutate", {
      p_property_id: propertyId,
      p_action: "import_summary",
      p_idempotency_key: v.idempotencyKey,
      p_payload: {
        reservation_id: v.reservationId,
        currency: v.currency,
        source: v.source,
        source_reference: v.sourceReference,
        source_status: v.sourceStatus,
        total_minor: v.totalMinor,
        paid_minor: v.paidMinor,
        reported_balance_minor: v.reportedBalanceMinor,
      },
    });
    if (error) return mapFinanceError(error);
    const parsedResult = z
      .object({ evidence_id: z.string(), replayed: z.boolean() })
      .safeParse(data);
    if (!parsedResult.success) return unexpected();
    return {
      status: "ok",
      data: { evidenceId: parsedResult.data.evidence_id, replayed: parsedResult.data.replayed },
    };
  }

  async function reconcileImportSummary(
    input: ReconcileImportSummaryInput,
  ): Promise<OperationResult<ReconcileImportSummaryResult>> {
    const parsed = reconcileSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const { data, error } = await db.rpc("finance_reconcile_import", {
      p_property_id: propertyId,
      p_summary_id: v.summaryId,
      p_idempotency_key: v.idempotencyKey,
      p_currency: v.confirmedCurrency,
      p_opening_amount_minor: v.openingAmountMinor,
      p_reason: v.reason,
      p_confirm_reported_balance: v.confirmReportedBalance,
    });
    if (error) return mapFinanceError(error);
    const r = reconcileResultSchema.safeParse(data);
    if (!r.success) return unexpected();
    return {
      status: "ok",
      data: {
        summaryId: r.data.summary_id,
        reconciliationId: r.data.reconciliation_id,
        folioId: r.data.folio_id,
        currency: r.data.currency,
        openingAmountMinor: r.data.opening_amount_minor,
        financialEntryId: r.data.financial_entry_id,
        revision: r.data.revision,
        replayed: r.data.replayed,
      },
    };
  }

  /** Pure read of imported evidence (newest first) for review/reconciliation screens. */
  async function listImportSummaries(
    input: ListImportSummariesInput,
  ): Promise<OperationResult<ImportSummaryListItem[]>> {
    const limit = Math.min(Math.max(input.limit ?? 200, 1), 500);
    const summaries = await db
      .from("finance_import_summaries")
      .select(
        "id, reservation_id, currency, source, source_reference, source_status, total_minor, paid_minor, reported_balance_minor, created_at",
      )
      .eq("property_id", propertyId)
      .eq("source", input.source)
      // A summary superseded by a newer export's version is history, not a candidate.
      .is("superseded_by", null)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(limit);
    if (summaries.error) return mapFinanceError(summaries.error);
    const rows = z
      .array(importRow.extend({ reservation_id: z.string() }))
      .safeParse(summaries.data);
    if (!rows.success) return unexpected();
    const ids = rows.data.map((s) => s.id);
    const recs = ids.length
      ? await db
          .from("finance_import_reconciliations")
          .select(
            "id, summary_id, folio_id, confirmed_currency, opening_amount_minor::text, financial_entry_id, reason, confirmed_by, confirmed_at",
          )
          .eq("property_id", propertyId)
          .in("summary_id", ids)
      : { data: [], error: null };
    if (recs.error) return mapFinanceError(recs.error);
    const parsedRecs = z.array(reconciliationRow).safeParse(recs.data);
    if (!parsedRecs.success) return unexpected();
    const bySummary = new Map(parsedRecs.data.map((r) => [r.summary_id, r]));
    const items = rows.data.map((s): ImportSummaryListItem => {
      const r = bySummary.get(s.id);
      return {
        id: s.id,
        reservationId: s.reservation_id,
        currency: s.currency,
        source: s.source,
        sourceReference: s.source_reference,
        sourceStatus: s.source_status,
        totalMinor: s.total_minor,
        paidMinor: s.paid_minor,
        reportedBalanceMinor: s.reported_balance_minor,
        createdAt: s.created_at,
        reconciliation: r
          ? {
              id: r.id,
              folioId: r.folio_id,
              currency: r.confirmed_currency,
              openingAmountMinor: r.opening_amount_minor,
              financialEntryId: r.financial_entry_id,
              reason: r.reason,
              confirmedBy: r.confirmed_by,
              confirmedAt: r.confirmed_at,
            }
          : null,
      };
    });
    return {
      status: "ok",
      data: input.onlyUnreconciled ? items.filter((i) => !i.reconciliation) : items,
    };
  }

  return {
    listImportSummaries,
    getReservationFinancialSummary,
    getReservationFinance,
    listCurrencies,
    openFolio,
    postEntry,
    reverseEntry,
    recordImportSummary,
    reconcileImportSummary,
  };
}
