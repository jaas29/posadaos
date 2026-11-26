// Serializable action results shared by the assistant server actions and client panels.
import type { AssistantResult, SuggestionMeta } from "@/modules/assistant/types";
import { blocksAutoInsert } from "@/modules/assistant/verify";

export type AssistantError = {
  status: "error";
  title: string;
  message: string;
  code: string;
};

export type ReplyState =
  | { status: "idle" }
  | AssistantError
  | { status: "ok"; text: string; meta: SuggestionMeta; blocked: boolean };

export type SummaryState =
  | { status: "idle" }
  | AssistantError
  | { status: "ok"; summary: string; highlights: string[]; meta: SuggestionMeta };

export type AnswerState =
  | { status: "idle"; question?: string }
  | (AssistantError & { question?: string })
  | {
      status: "ok";
      answer: string;
      meta: SuggestionMeta;
      question: string;
      proposals: import("@/modules/assistant/types").AssistantProposal[];
    };

const TITLES: Record<string, string> = {
  not_configured: "Asistente no configurado",
  limit_reached: "Límite diario alcanzado",
  permission_denied: "Acción no permitida",
  timeout: "Tiempo de espera agotado",
  rate_limited: "Demasiadas solicitudes",
  refused: "El asistente no respondió",
  truncated: "Sugerencia incompleta",
  provider_error: "Proveedor no disponible",
  invalid_output: "Respuesta inválida",
  read_failed: "Datos no disponibles",
};

export function assistantError(
  result: Exclude<AssistantResult<unknown>, { status: "ok" }>,
): AssistantError {
  return {
    status: "error",
    title:
      TITLES[result.code] ??
      (result.status === "not_found" ? "No encontrado" : "No se pudo sugerir"),
    message: result.message,
    code: result.code,
  };
}

export function isBlocked(meta: SuggestionMeta) {
  return blocksAutoInsert(meta.flags);
}
