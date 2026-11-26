// Narrow read interfaces the assistant depends on. Each is satisfied by another module's
// PUBLIC read operation, created with the signed-in staff member's user-scoped client, so
// permissions and row-level property scope are rechecked on every read. None of these
// operations writes anything.
import type { FinanceReadService } from "@/contracts/finance";
import type {
  CalendarRange,
  CalendarView,
  ReservationDetail,
  ReservationSearchInput,
  ReservationSearchResult,
} from "@/contracts/reservations";
import type { OperationResult } from "@/contracts/result";
import type { ThreadDetail } from "@/modules/messaging";
import type { QuoteRequest, RatePlan, StayQuote } from "@/modules/rates/types";
import type { StayStatus } from "@/modules/reservations/stays";
import type { AssistantSettings } from "./hotel-facts";
import type { AssistantKind } from "./types";

import type { ReportingReadService } from "@/modules/reporting";
import type { OperationsTask } from "@/modules/operations";

export interface AssistantReadPorts {
  reporting?: ReportingReadService;
  listTasks?: () => Promise<OperationResult<OperationsTask[]>>;
  getThread(threadId: string): Promise<OperationResult<ThreadDetail>>;
  getReservation(reservationId: string): Promise<OperationResult<ReservationDetail>>;
  searchReservations(
    input: ReservationSearchInput,
  ): Promise<OperationResult<ReservationSearchResult>>;
  getStayStatus(reservationId: string): Promise<OperationResult<StayStatus>>;
  getCalendar(range: CalendarRange): Promise<OperationResult<CalendarView>>;
  listRatePlans(): Promise<OperationResult<RatePlan[]>>;
  quote(request: QuoteRequest): Promise<OperationResult<StayQuote>>;
  /** P07 finance reader; absent until integrated, in which case balances are unknown. */
  finance?: FinanceReadService;
}

export interface AuditEntry {
  kind: AssistantKind;
  subjectId: string | null;
  outcome:
    "suggested" | "flagged" | "refused" | "timeout" | "rate_limited" | "failed" | "limit_reached";
  provider: string;
  model: string;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cost_micro_usd: number;
    latency_ms: number;
    tool_calls: number;
  };
  referenceIds: string[];
  flags: string[];
  suggestionSha256: string | null;
  suggestionLength: number | null;
}

/** Assistant-owned persistence: settings (read) and the suggestion audit (append-only). */
export interface AssistantStore {
  getSettings(): Promise<OperationResult<AssistantSettings | null>>;
  reserve(
    entry: Pick<AuditEntry, "kind" | "subjectId" | "provider" | "model">,
  ): Promise<OperationResult<string | null>>;
  record(entry: AuditEntry & { reservationId: string }): Promise<OperationResult<string>>;
}
