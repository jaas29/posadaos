import type { OperationResult } from "./result";

/** Signed integer minor units: positive means guest owes, negative means credit. */
export interface FolioBalanceSummary {
  folioId: string;
  currency: string;
  balanceMinor: string;
  revision: number;
}

export interface ReservationFinancialSummary {
  reservationId: string;
  folios: FolioBalanceSummary[];
  /** Unreconciled import evidence blocks treating the ledger as a settled balance. */
  unreconciled: boolean;
}

/** Pure and nonlocking; a missing/failed summary never means a zero balance. */
export interface FinanceReadService {
  getReservationFinancialSummary(
    reservationId: string,
  ): Promise<OperationResult<ReservationFinancialSummary>>;
}

/** A deliberate owner/elevated reconciliation of one imported reported balance. */
export interface ReconcileImportSummaryInput {
  summaryId: string;
  confirmedCurrency: string;
  /** Must be explicitly submitted and equal the source reported balance. */
  openingAmountMinor: string;
  reason: string;
  idempotencyKey: string;
  confirmReportedBalance: true;
}

export interface ReconcileImportSummaryResult {
  summaryId: string;
  reconciliationId: string;
  folioId: string;
  currency: string;
  openingAmountMinor: string;
  financialEntryId: string | null;
  revision: number;
  replayed: boolean;
}

/** Writes only after a staff form submission; property scope comes from Actor. */
export interface FinanceImportReconciliationService {
  reconcileImportSummary(
    input: ReconcileImportSummaryInput,
  ): Promise<OperationResult<ReconcileImportSummaryResult>>;
}

/** Ordinary checkout forms echo every folio revision; SQL rechecks atomically. */
export type ExpectedFolioRevisions = Pick<FolioBalanceSummary, "folioId" | "revision">[];
