import type { OperationResult } from "@/contracts/result";
import type { BlockConflict } from "@/modules/operations";

export interface OpsFormState {
  status: "idle" | "error";
  title?: string;
  message?: string;
  code?: string;
  field?: string;
  conflicts?: BlockConflict[];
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

export function opsFailure(
  result: Exclude<OperationResult<unknown>, { status: "ok" }>,
  values: Record<string, string>,
): OpsFormState {
  const details =
    result.status === "conflict"
      ? (result.details as { conflicts?: BlockConflict[] } | undefined)
      : undefined;
  return {
    status: "error",
    title:
      result.status === "conflict" && result.code === "stale_revision"
        ? "La tarea cambió mientras la editaba"
        : TITLES[result.status],
    message: result.message,
    code: result.code,
    field: result.status === "validation" ? result.field?.split(".").pop() : undefined,
    conflicts: details?.conflicts,
    idempotencyKey:
      result.status === "retryable_failure" ? values.idempotencyKey : crypto.randomUUID(),
    values,
  };
}

export const deniedState = (values: Record<string, string>, message: string): OpsFormState => ({
  status: "error",
  title: "Acción no permitida",
  message,
  code: "permission_denied",
  idempotencyKey: values.idempotencyKey,
  values,
});
