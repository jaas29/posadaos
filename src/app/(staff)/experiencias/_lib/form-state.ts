import type { OperationResult } from "@/contracts/result";

export interface ExpFormState {
  status: "idle" | "error";
  title?: string;
  message?: string;
  code?: string;
  field?: string;
  /** Key for the next submission: kept after retryable failures, fresh otherwise. */
  idempotencyKey?: string;
  values?: Record<string, string>;
}

const TITLES: Record<string, string> = {
  conflict: "Conflicto",
  validation: "Revise los datos",
  denied: "Acción no permitida",
  not_found: "No encontrado",
  retryable_failure: "No se pudo guardar",
  provider_pending: "Pendiente",
};

export function expFailure(
  result: Exclude<OperationResult<unknown>, { status: "ok" }>,
  values: Record<string, string>,
): ExpFormState {
  return {
    status: "error",
    title:
      result.status === "conflict" && result.code === "stale_revision"
        ? "La solicitud cambió mientras la editaba"
        : TITLES[result.status],
    message: result.message,
    code: result.code,
    field: result.status === "validation" ? result.field?.split(".").pop() : undefined,
    idempotencyKey:
      result.status === "retryable_failure" ? values.idempotencyKey : crypto.randomUUID(),
    values,
  };
}

export const deniedState = (values: Record<string, string>, message: string): ExpFormState => ({
  status: "error",
  title: "Acción no permitida",
  message,
  code: "permission_denied",
  idempotencyKey: values.idempotencyKey,
  values,
});
