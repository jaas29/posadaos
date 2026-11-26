"use server";

// P08 staff actions: create a hosted payment link, verify with the processor, request and
// verify a refund. Money state changes only from provider evidence (trusted boundary); these
// actions never post a payment or refund entry themselves.
import type { Route } from "next";
import { redirect } from "next/navigation";
import { authorize } from "@/modules/access";
import { parseMajorAmount } from "@/modules/finance";
import {
  completeCheckoutCreation,
  createPaymentService,
  CREATE_LINK_PERMISSION,
  loadAttempt,
  readPaymentConfig,
  REFUND_PERMISSION,
  resolvePaymentProvider,
  UNCONFIGURED_ACCOUNT,
  UNCONFIGURED_PROVIDER,
  verifyAttempt,
  verifyRefund,
} from "@/modules/payments";
import { localChannelPool } from "@/platform/local-db";
import { createUserClient } from "@/platform/supabase/server";
import { deniedState, fieldError, financeFailure, type FinanceFormState } from "./form-state";
import { requireFinanceStaff } from "./services";

const values = (formData: FormData) =>
  Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)])) as Record<
    string,
    string
  >;

const back = (v: Record<string, string>, result: string) =>
  redirect(
    `/folios/reserva/${encodeURIComponent(v.reservationId ?? "")}?resultado=${result}` as Route,
  );

const LINK_DENIED = "Su rol no puede crear enlaces de pago en este hotel.";
const REFUND_DENIED =
  "Solo un propietario/a (o personal con permiso de reembolso) puede solicitar reembolsos. No se solicitó nada.";

function failure(code: string, message: string, v: Record<string, string>): FinanceFormState {
  return financeFailure(
    { status: "retryable_failure", code, message, correlationId: crypto.randomUUID() },
    v,
  );
}

async function provider() {
  const config = readPaymentConfig();
  const sql = config.state === "configured" ? await localChannelPool() : null;
  return { config, sql, adapter: resolvePaymentProvider(config, sql) };
}

async function staff() {
  const context = await requireFinanceStaff();
  const client = await createUserClient();
  return { ...context, payments: createPaymentService(client, context.actor) };
}

export async function createPaymentLinkAction(
  _prev: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const v = values(formData);
  const { actor, finance, payments } = await staff();
  if (!authorize(actor, CREATE_LINK_PERMISSION)) return deniedState(v, LINK_DENIED);
  const currencies = await finance.listCurrencies();
  if (!currencies)
    return failure("currencies_unavailable", "No se pudo leer la configuración de monedas.", v);
  const currency = currencies.find((c) => c.currency === v.currency);
  if (!currency) return fieldError(v, "amount", "Esa moneda no está habilitada para este hotel.");
  const amount = parseMajorAmount(v.amount ?? "", currency.scale);
  if (!amount.ok) return fieldError(v, "amount", amount.message);
  const description = (v.description ?? "").trim();
  if (!description) return fieldError(v, "description", "Describa el cobro.");

  const { config, sql, adapter } = await provider();
  const result = await payments.createAttempt({
    idempotencyKey: v.idempotencyKey ?? "",
    folioId: v.folioId ?? "",
    amountMinor: amount.minor,
    currency: currency.currency,
    description,
    provider: adapter ? adapter.provider : UNCONFIGURED_PROVIDER,
    accountRef: adapter && config.state === "configured" ? config.accountRef : UNCONFIGURED_ACCOUNT,
    mode: adapter ? adapter.mode : "unconfigured",
  });
  if (result.status !== "ok") return financeFailure(result, v);
  if (!adapter || !sql || result.data.state === "unconfigured") back(v, "enlace_pendiente");

  const attempt = await loadAttempt(sql!, result.data.attemptId, actor.property.id);
  if (!attempt) return failure("attempt_unavailable", "No se pudo leer el cobro recién creado.", v);
  if (attempt.state === "creating") {
    const applied = await completeCheckoutCreation(sql!, adapter!, attempt);
    if (applied.status !== "ok") back(v, "enlace_desconocido");
    else back(v, applied.data.state === "open" ? "enlace_creado" : `enlace_${applied.data.state}`);
  }
  back(v, result.data.replayed ? "repetida" : "enlace_creado");
  return { status: "idle" };
}

export async function verifyAttemptAction(
  _prev: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const v = values(formData);
  const { actor } = await staff();
  if (!authorize(actor, CREATE_LINK_PERMISSION)) return deniedState(v, LINK_DENIED);
  const { sql, adapter } = await provider();
  if (!adapter || !sql) back(v, "verificacion_no_disponible");
  const attempt = await loadAttempt(sql!, v.attemptId ?? "", actor.property.id);
  if (!attempt || attempt.provider !== adapter!.provider) back(v, "verificacion_no_disponible");
  const result = await verifyAttempt(sql!, adapter!, attempt!, actor.userId);
  back(v, result.status === "ok" ? "verificado" : "verificacion_no_disponible");
  return { status: "idle" };
}

export async function requestRefundAction(
  _prev: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const v = values(formData);
  const { actor, finance, payments } = await staff();
  if (!authorize(actor, REFUND_PERMISSION)) return deniedState(v, REFUND_DENIED);
  const currencies = await finance.listCurrencies();
  const currency = currencies?.find((c) => c.currency === v.currency);
  if (!currency) return fieldError(v, "amount", "Esa moneda no está habilitada para este hotel.");
  const amount = parseMajorAmount(v.amount ?? "", currency.scale);
  if (!amount.ok) return fieldError(v, "amount", amount.message);
  const result = await payments.requestRefund({
    idempotencyKey: v.idempotencyKey ?? "",
    attemptId: v.attemptId ?? "",
    amountMinor: amount.minor,
    reason: v.reason ?? "",
  });
  if (result.status !== "ok") return financeFailure(result, v);
  back(v, result.data.replayed ? "repetida" : "reembolso_solicitado");
  return { status: "idle" };
}

export async function verifyRefundAction(
  _prev: FinanceFormState,
  formData: FormData,
): Promise<FinanceFormState> {
  const v = values(formData);
  const { actor, payments } = await staff();
  if (!authorize(actor, REFUND_PERMISSION)) return deniedState(v, REFUND_DENIED);
  if (!(await payments.refundBelongsToProperty(v.refundId ?? ""))) {
    return failure("refund_not_found", "El reembolso no existe en este hotel.", v);
  }
  const { sql, adapter } = await provider();
  if (!adapter || !sql) back(v, "verificacion_no_disponible");
  const result = await verifyRefund(sql!, adapter!, v.refundId!, actor.userId);
  back(
    v,
    result.status === "ok"
      ? "reembolso_verificado"
      : result.status === "not_found"
        ? "reembolso_no_encontrado"
        : "verificacion_no_disponible",
  );
  return { status: "idle" };
}
