import type { FailedResult } from "@/contracts/result";

export interface MessagingFormState {
  status: "idle" | "error";
  title?: string;
  message?: string;
  code?: string;
  field?: string;
  /** Key for the next submission: kept after retryable failures, fresh otherwise. */
  idempotencyKey?: string;
  values?: Record<string, string>;
}

const TITLES: Record<FailedResult["status"], string> = {
  conflict: "Conflicto",
  validation: "Revise los datos",
  denied: "Acción no permitida",
  not_found: "No encontrado",
  retryable_failure: "No se pudo guardar",
  provider_pending: "Canal no disponible",
};

export function messagingFailure(
  result: FailedResult,
  values: Record<string, string>,
): MessagingFormState {
  return {
    status: "error",
    title: TITLES[result.status],
    message: result.message,
    code: result.code,
    field: result.status === "validation" ? result.field?.split(".").pop() : undefined,
    idempotencyKey:
      result.status === "retryable_failure" ? values.idempotencyKey : crypto.randomUUID(),
    values,
  };
}
