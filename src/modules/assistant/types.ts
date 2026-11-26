// Assistant module domain types (ARCHITECTURE §6: `answer`, `suggest`).
// Every suggestion is a proposal for a staff member to review. Nothing here can create,
// change, send, charge, refund or schedule anything: there is no write operation to call.

export type AssistantKind = "reply_draft" | "stay_summary" | "staff_answer";
export type Language = "es" | "en";

export const KIND_LABELS: Record<AssistantKind, string> = {
  reply_draft: "Sugerencia de respuesta",
  stay_summary: "Resumen de reserva",
  staff_answer: "Respuesta al personal",
};

/**
 * One grounded fact the model may restate. `value` is exact text produced by application
 * code (module reads and calculations); the model never computes figures itself.
 */
export interface GroundingFact {
  /** Stable reference shown to staff and recorded in the audit, e.g. "hotel:checkin". */
  id: string;
  source:
    | "hotel"
    | "guest"
    | "reservation"
    | "stay"
    | "availability"
    | "rate"
    | "finance"
    | "report"
    | "operations";
  /** Topic key used for grounding checks and the deterministic provider. */
  topic: string;
  /** Spanish label shown to staff. */
  label: string;
  value: string;
  /** Optional English wording configured by the hotel. */
  valueEn?: string;
  /** True when the application explicitly does not know this value. */
  unknown?: boolean;
}

export type GroundingFlagCode =
  | "unverified_amount"
  | "unverified_percentage"
  | "action_claim"
  | "unverified_detail"
  | "language_mismatch"
  | "unknown_reference";

export interface GroundingFlag {
  code: GroundingFlagCode;
  /** Spanish explanation for staff. */
  message: string;
  /** Offending text fragment, when there is one. */
  excerpt?: string;
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  toolCalls: number;
  latencyMs: number;
}

export interface SuggestionMeta {
  /** Completed audit row id. Failed completion discards the suggestion. */
  suggestionId: string | null;
  provider: "anthropic" | "fixture";
  model: string;
  /** True for the deterministic demonstration provider: no model produced the text. */
  isDemo: boolean;
  language: Language;
  usage: UsageSummary;
  /** Estimated USD cost as a decimal string, or null when the model price is unknown. */
  estimatedCostUsd: string | null;
  references: { id: string; label: string }[];
  unknowns: string[];
  flags: GroundingFlag[];
}

export interface ReplySuggestion {
  text: string;
  meta: SuggestionMeta;
}

export interface StaySummarySuggestion {
  summary: string;
  highlights: string[];
  meta: SuggestionMeta;
}

export interface AssistantProposal {
  kind: "booking" | "task";
  label: string;
  href: `/reservas/nueva?${string}` | `/operaciones/tareas/nueva?${string}`;
  /** Explicit values for a human-reviewed ordinary form; never a write command. */
  fields: Record<string, string>;
  referenceIds: string[];
  warning: string;
}

export interface StaffAnswer {
  proposals: AssistantProposal[];
  answer: string;
  meta: SuggestionMeta;
}

export type AssistantFailureCode =
  | "timeout"
  | "rate_limited"
  | "refused"
  | "truncated"
  | "provider_error"
  | "invalid_output"
  | "read_failed"
  | "audit_failed";

export type AssistantResult<T> =
  | { status: "ok"; data: T }
  | { status: "unavailable"; code: "not_configured" | "limit_reached"; message: string }
  | { status: "denied"; code: "permission_denied"; message: string }
  | { status: "not_found"; code: string; message: string }
  | { status: "validation"; code: string; message: string }
  | { status: "failed"; code: AssistantFailureCode; message: string };

export const FAILURE_MESSAGES: Record<AssistantFailureCode, string> = {
  audit_failed:
    "No se pudo completar el registro de uso del asistente. El intento sigue contabilizado y la sugerencia se descartó; no se realizó ninguna acción del hotel.",
  timeout:
    "El asistente tardó demasiado en responder. No se generó ninguna sugerencia; intente de nuevo o redacte la respuesta manualmente.",
  rate_limited:
    "El proveedor del asistente está limitando las solicitudes en este momento. Espere un minuto e intente de nuevo.",
  refused: "El asistente se negó a generar esta sugerencia. Redacte la respuesta manualmente.",
  truncated:
    "La sugerencia quedó incompleta y se descartó. Intente de nuevo con una consulta más corta.",
  provider_error:
    "El proveedor del asistente no está disponible. No se generó ninguna sugerencia; las demás funciones del hotel siguen disponibles.",
  invalid_output:
    "El asistente devolvió una respuesta con un formato inválido y se descartó. Intente de nuevo.",
  read_failed:
    "No se pudieron leer los datos necesarios para la sugerencia. No se consultó al asistente.",
};
