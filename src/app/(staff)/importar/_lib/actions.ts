"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { RECONCILE_PERMISSION, parseSignedMajorAmount } from "@/modules/finance";
import type { OperationResult } from "@/contracts/result";
import { categoryMapFrom, requireImportStaff } from "./services";

export interface ImportFormState {
  status: "idle" | "error";
  title?: string;
  message?: string;
  code?: string;
  field?: string;
  idempotencyKey?: string;
  values?: Record<string, string>;
}

const TITLES: Record<string, string> = {
  conflict: "Conflicto",
  validation: "Revise los datos",
  denied: "Acción no permitida",
  not_found: "No encontrado",
  retryable_failure: "No se pudo completar",
  provider_pending: "Pendiente",
};

function failed(
  result: Exclude<OperationResult<unknown>, { status: "ok" }>,
  values: Record<string, string>,
): ImportFormState {
  return {
    status: "error",
    title: TITLES[result.status],
    message: result.message,
    code: result.code,
    field: result.status === "validation" ? result.field : undefined,
    idempotencyKey:
      result.status === "retryable_failure" ? values.idempotencyKey : crypto.randomUUID(),
    values,
  };
}

const textValues = (formData: FormData) =>
  Object.fromEntries(
    [...formData.entries()]
      .filter(([, v]) => typeof v === "string")
      .map(([k, v]) => [k, String(v)]),
  ) as Record<string, string>;

export async function uploadAction(
  _prev: ImportFormState,
  formData: FormData,
): Promise<ImportFormState> {
  const { imports } = await requireImportStaff();
  const file = formData.get("archivo");
  if (!(file instanceof File) || file.size === 0) {
    return {
      status: "error",
      title: "Revise los datos",
      message: "Seleccione el archivo .xlsx del reporte de reservas.",
      code: "file_required",
      field: "archivo",
    };
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const staged = await imports.stage(file.name, bytes);
  if (staged.status !== "ok") return failed(staged, {});
  redirect(`/importar/vista-previa?token=${staged.data.token}` as Route);
}

export async function applyAction(
  _prev: ImportFormState,
  formData: FormData,
): Promise<ImportFormState> {
  const v = textValues(formData);
  const { imports } = await requireImportStaff();
  const result = await imports.apply(
    v.token ?? "",
    {
      currency: v.moneda ? v.moneda : null,
      categoryMap: categoryMapFrom(formData.entries()),
      exportDate: v.fecha_exportacion ? v.fecha_exportacion : null,
    },
    v.idempotencyKey ?? "",
  );
  if (result.status !== "ok") return failed(result, v);
  redirect(
    `/importar/lotes/${result.data.batchId}?resultado=${result.data.replayed ? "repetida" : "aplicada"}` as Route,
  );
}

export async function reconcileAction(
  _prev: ImportFormState,
  formData: FormData,
): Promise<ImportFormState> {
  const v = textValues(formData);
  const { actor, imports } = await requireImportStaff();
  const invalid = (field: string, message: string): ImportFormState => ({
    status: "error",
    title: "Revise los datos",
    message,
    code: "invalid_input",
    field,
    idempotencyKey: v.idempotencyKey,
    values: v,
  });
  if (!actor.permissions.has(RECONCILE_PERMISSION)) {
    return {
      status: "error",
      title: "Acción no permitida",
      message: "Solo un propietario/a puede conciliar saldos importados.",
      code: "permission_denied",
      values: v,
    };
  }
  if (v.confirm !== "on") {
    return invalid(
      "confirm",
      "Confirme que el saldo inicial coincide con el saldo reportado por la fuente.",
    );
  }
  const currencies = await imports.finance.listCurrencies();
  const currency = currencies?.find((c) => c.currency === v.currency);
  if (!currency) return invalid("currency", "Confirme una moneda habilitada para este hotel.");
  const opening = parseSignedMajorAmount(v.openingAmount ?? "", currency.scale);
  if (!opening.ok) return invalid("openingAmount", opening.message);
  const result = await imports.finance.reconcileImportSummary({
    summaryId: v.summaryId ?? "",
    confirmedCurrency: currency.currency,
    openingAmountMinor: opening.minor,
    reason: v.reason ?? "",
    idempotencyKey: v.idempotencyKey ?? "",
    confirmReportedBalance: true,
  });
  if (result.status !== "ok") return failed(result, v);
  redirect(
    `/importar/conciliar?resultado=${result.data.replayed ? "repetida" : "conciliado"}` as Route,
  );
}
