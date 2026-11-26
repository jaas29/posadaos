import type { OperationResult } from "@/contracts/result";

export interface FinanceFormState {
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

export function financeFailure(
  result: Exclude<OperationResult<unknown>, { status: "ok" }>,
  values: Record<string, string>,
): FinanceFormState {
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

export function fieldError(
  values: Record<string, string>,
  field: string,
  message: string,
): FinanceFormState {
  return {
    status: "error",
    title: "Revise los datos",
    message,
    code: "invalid_input",
    field,
    idempotencyKey: values.idempotencyKey,
    values,
  };
}

export const deniedState = (values: Record<string, string>, message: string): FinanceFormState => ({
  status: "error",
  title: "Acción no permitida",
  message,
  code: "permission_denied",
  idempotencyKey: values.idempotencyKey,
  values,
});
