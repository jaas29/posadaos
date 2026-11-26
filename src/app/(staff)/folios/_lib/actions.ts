"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { authorize } from "@/modules/access";
import {
  KIND_PERMISSION,
  OPEN_FOLIO_PERMISSION,
  parseMajorAmount,
  parseSignedMajorAmount,
  POSTABLE_KINDS,
  RECONCILE_PERMISSION,
  REVERSE_PERMISSION,
  type PostableKind,
} from "@/modules/finance";
import { deniedState, fieldError, financeFailure, type FinanceFormState } from "./form-state";
import { requireFinanceStaff } from "./services";

const values = (formData: FormData) =>
  Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)])) as Record<
    string,
    string
  >;

const DENIED = "No tiene permiso para esta operación financiera en este hotel.";

const back = (v: Record<string, string>, result: string) =>
  redirect(
    `/folios/reserva/${encodeURIComponent(v.reservationId ?? "")}?resultado=${result}` as Route,
  );

export async function openFolioAction(
  _prev: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const v = values(formData);
  const { actor, finance } = await requireFinanceStaff();
  if (!authorize(actor, OPEN_FOLIO_PERMISSION)) return deniedState(v, DENIED);
  const result = await finance.openFolio({
    idempotencyKey: v.idempotencyKey ?? "",
    reservationId: v.reservationId ?? "",
    currency: v.currency ?? "",
  });
  if (result.status !== "ok") return financeFailure(result, v);
  back(v, result.data.replayed ? "repetida" : "folio_abierto");
  return { status: "idle" };
}

export async function postEntryAction(
  _prev: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const v = values(formData);
  const { actor, finance } = await requireFinanceStaff();
  const kind = (POSTABLE_KINDS as readonly string[]).includes(v.kind ?? "")
    ? (v.kind as PostableKind)
    : null;
  if (!kind) return fieldError(v, "kind", "Seleccione el tipo de movimiento.");
  if (!authorize(actor, KIND_PERMISSION[kind])) return deniedState(v, DENIED);
  // Scale comes from the property's configured currency, never from the submitted form.
  const currencies = await finance.listCurrencies();
  const currency = currencies?.find((c) => c.currency === v.currency);
  if (!currencies) {
    return financeFailure(
      {
        status: "retryable_failure",
        code: "currencies_unavailable",
        message: "No se pudo leer la configuración de monedas. Intente de nuevo.",
        correlationId: crypto.randomUUID(),
      },
      v,
    );
  }
  if (!currency) {
    return fieldError(v, "amount", "Esa moneda no está habilitada para este hotel.");
  }
  const amount = parseMajorAmount(v.amount ?? "", currency.scale);
  if (!amount.ok) return fieldError(v, "amount", amount.message);
  const isMoney = kind === "payment" || kind === "refund";
  const result = await finance.postEntry({
    idempotencyKey: v.idempotencyKey ?? "",
    folioId: v.folioId ?? "",
    kind,
    amountMinor: amount.minor,
    currency: currency.currency,
    description: v.description ?? "",
    reason: v.reason ?? "",
    direction:
      kind === "adjustment"
        ? v.direction === "decrease"
          ? "decrease"
          : v.direction === "increase"
            ? "increase"
            : undefined
        : undefined,
    paymentMethod: isMoney && v.paymentMethod ? (v.paymentMethod as "cash") : undefined,
    isDeposit: kind === "payment" && v.isDeposit === "on",
    sourceReference: v.sourceReference,
  });
  if (result.status !== "ok") return financeFailure(result, v);
  back(v, result.data.replayed ? "repetida" : `registrado_${kind}`);
  return { status: "idle" };
}

export async function reverseEntryAction(
  _prev: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const v = values(formData);
  const { actor, finance } = await requireFinanceStaff();
  if (!authorize(actor, REVERSE_PERMISSION)) return deniedState(v, DENIED);
  const result = await finance.reverseEntry({
    idempotencyKey: v.idempotencyKey ?? "",
    folioId: v.folioId ?? "",
    entryId: v.entryId ?? "",
    reason: v.reason ?? "",
  });
  if (result.status !== "ok") return financeFailure(result, v);
  back(v, result.data.replayed ? "repetida" : "revertido");
  return { status: "idle" };
}

export async function reconcileImportAction(
  _prev: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const v = values(formData);
  const { actor, finance } = await requireFinanceStaff();
  if (!authorize(actor, RECONCILE_PERMISSION)) return deniedState(v, DENIED);
  if (v.confirm !== "on") {
    return fieldError(
      v,
      "confirm",
      "Confirme que el saldo inicial coincide con el saldo reportado por la fuente.",
    );
  }
  const currencies = await finance.listCurrencies();
  const currency = currencies?.find((c) => c.currency === v.currency);
  if (!currency) {
    return fieldError(v, "currency", "Confirme una moneda habilitada para este hotel.");
  }
  const opening = parseSignedMajorAmount(v.openingAmount ?? "", currency.scale);
  if (!opening.ok) return fieldError(v, "openingAmount", opening.message);
  const result = await finance.reconcileImportSummary({
    summaryId: v.summaryId ?? "",
    confirmedCurrency: currency.currency,
    openingAmountMinor: opening.minor,
    reason: v.reason ?? "",
    idempotencyKey: v.idempotencyKey ?? "",
    confirmReportedBalance: true,
  });
  if (result.status !== "ok") return financeFailure(result, v);
  back(v, result.data.replayed ? "repetida" : "conciliado");
  return { status: "idle" };
}
