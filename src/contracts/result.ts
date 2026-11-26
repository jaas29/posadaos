// Explicit operation outcomes shared by every module (ARCHITECTURE section 6).
// `message` is always Spanish, user-presentable text; `code` is a stable machine key.

export type ConflictCode =
  | "inventory_unavailable"
  | "room_unavailable"
  | "idempotency_key_reused"
  | "stale_revision"
  | "price_changed"
  | "import_summary_already_reconciled"
  | "import_summary_superseded"
  | "multiple_import_summaries_need_batch_reconciliation"
  | "folio_has_existing_entries";

export type DeniedCode = "not_authenticated" | "permission_denied";

export type OperationResult<T> =
  | { status: "ok"; data: T }
  | { status: "conflict"; code: ConflictCode; message: string; details?: unknown }
  | { status: "denied"; code: DeniedCode; message: string }
  | { status: "not_found"; code: string; message: string }
  | {
      status: "validation";
      code: string;
      message: string;
      field?: string;
      itemIndex?: number;
    }
  | { status: "provider_pending"; code: string; message: string }
  | { status: "retryable_failure"; code: string; message: string; correlationId: string };

export type FailedResult = Exclude<OperationResult<never>, { status: "ok" }>;

export function ok<T>(data: T): OperationResult<T> {
  return { status: "ok", data };
}
