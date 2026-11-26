import type { FailedResult } from "@/contracts/result";

export interface ConfigFormState {
  status: "idle" | "error";
  title?: string;
  message?: string;
  code?: string;
  field?: string;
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

export function configFailure(
  result: FailedResult,
  values: Record<string, string>,
): ConfigFormState {
  return {
    status: "error",
    title: TITLES[result.status],
    message: result.message,
    code: result.code,
    field: result.status === "validation" ? result.field : undefined,
    values,
  };
}

export const deniedState = (values: Record<string, string>, message: string): ConfigFormState => ({
  status: "error",
  title: "Acción no permitida",
  message,
  code: "permission_denied",
  values,
});
