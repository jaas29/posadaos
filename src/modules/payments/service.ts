// Staff-side payment operations (P08) over the user's own Supabase session: SQL rechecks
// payments.record (checkout links) and finance.refund (refunds) on every call.
import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";
import type { Actor, Permission } from "@/contracts/access";
import type { FailedResult, OperationResult } from "@/contracts/result";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import type { AttemptState, RefundState } from "./types";

export const CREATE_LINK_PERMISSION: Permission = "payments.record";
export const REFUND_PERMISSION: Permission = "finance.refund";

const VALIDATION: Record<string, string> = {
  action_invalid: "La operación de pago no es válida. Recargue la página.",
  key_invalid: "La solicitud no tiene un identificador válido. Recargue la página.",
  amount_invalid: "Ingrese un monto positivo en unidades menores enteras.",
  currency_mismatch:
    "La moneda del cobro no coincide con la moneda del folio. No se creó el enlace.",
  currency_not_configured: "Esa moneda no está habilitada para este hotel.",
  provider_invalid: "La configuración del procesador no es válida. No se creó el enlace.",
  description_invalid: "Describa el cobro (máximo 300 caracteres).",
  reason_invalid: "Indique el motivo del reembolso (máximo 1000 caracteres).",
  refund_not_allowed:
    "Solo se puede reembolsar un cobro en línea con pago confirmado por el procesador.",
  refund_exceeds_paid:
    "El reembolso supera lo pagado y aún no reembolsado de este cobro. No se solicitó nada.",
};

const NOT_FOUND: Record<string, string> = {
  folio_not_found: "El folio no existe en este hotel.",
  attempt_not_found: "El cobro en línea no existe en este hotel.",
  reservation_not_found: "La reserva no existe.",
};

export function mapPaymentError(
  error: Pick<PostgrestError, "code" | "message" | "details">,
): FailedResult {
  if (error.code === "PT401") {
    return { status: "denied", code: "not_authenticated", message: "Inicie sesión de nuevo." };
  }
  if (error.code === "PT403") {
    return {
      status: "denied",
      code: "permission_denied",
      message: "No tiene permiso para esta operación de pago en este hotel.",
    };
  }
  if (error.code === "PT404") {
    return {
      status: "not_found",
      code: error.message,
      message: NOT_FOUND[error.message] ?? "El registro no existe.",
    };
  }
  if (error.code === "PT409") {
    return {
      status: "conflict",
      code: "idempotency_key_reused",
      message: "Esta solicitud ya se usó con datos diferentes. Recargue la página.",
    };
  }
  if (error.code === "PT422" && error.details && error.details in VALIDATION) {
    return { status: "validation", code: error.details, message: VALIDATION[error.details]! };
  }
  const correlationId = crypto.randomUUID();
  return {
    status: "retryable_failure",
    code: "payments_failed",
    message: `No se pudo completar la operación de pago; no se asumió ningún resultado (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

export interface PaymentAttemptView {
  id: string;
  folioId: string;
  currency: string;
  amountMinor: string;
  paidMinor: string;
  description: string;
  provider: string;
  mode: "unconfigured" | "test" | "sandbox" | "live";
  state: AttemptState;
  checkoutReference: string | null;
  checkoutUrl: string | null;
  expiresAt: string | null;
  lastCode: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  refunds: PaymentRefundView[];
  events: PaymentEventView[];
}

export interface PaymentRefundView {
  id: string;
  amountMinor: string;
  currency: string;
  reason: string;
  state: RefundState;
  providerRefundReference: string | null;
  lastCode: string | null;
  requestedBy: string;
  createdAt: string;
}

export interface PaymentEventView {
  id: string;
  eventType: string;
  evidence: "webhook" | "verification" | "adapter_response";
  outcome: string;
  amountMinor: string | null;
  currency: string | null;
  receivedAt: string;
}

const attemptRow = z.object({
  id: z.string(),
  folio_id: z.string(),
  currency: z.string(),
  amount_minor: z.string(),
  paid_minor: z.string(),
  description: z.string(),
  provider: z.string(),
  mode: z.enum(["unconfigured", "test", "sandbox", "live"]),
  state: z.string(),
  checkout_reference: z.string().nullable(),
  checkout_url: z.string().nullable(),
  expires_at: z.string().nullable(),
  last_code: z.string().nullable(),
  created_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
const refundRow = z.object({
  id: z.string(),
  attempt_id: z.string(),
  amount_minor: z.string(),
  currency: z.string(),
  reason: z.string(),
  state: z.string(),
  provider_refund_reference: z.string().nullable(),
  last_code: z.string().nullable(),
  requested_by: z.string(),
  created_at: z.string(),
});
const eventRow = z.object({
  id: z.string(),
  attempt_id: z.string(),
  event_type: z.string(),
  evidence: z.enum(["webhook", "verification", "adapter_response"]),
  outcome: z.string(),
  amount_minor: z.string().nullable(),
  currency: z.string().nullable(),
  received_at: z.string(),
});

const mutationResult = z.object({ replayed: z.boolean() }).loose();

export function createPaymentService(client: AppSupabaseClient, actor: Actor) {
  const propertyId = actor.property.id;

  async function listForReservation(
    reservationId: string,
  ): Promise<OperationResult<PaymentAttemptView[]>> {
    if (!z.uuid().safeParse(reservationId).success) {
      return {
        status: "not_found",
        code: "reservation_not_found",
        message: "La reserva no existe.",
      };
    }
    const attempts = await client
      .from("payment_attempts")
      .select(
        "id, folio_id, currency, amount_minor::text, paid_minor::text, description, provider, mode, state, checkout_reference, checkout_url, expires_at, last_code, created_by, created_at, updated_at",
      )
      .eq("property_id", propertyId)
      .eq("reservation_id", reservationId)
      .order("created_at", { ascending: false });
    if (attempts.error) return mapPaymentError(attempts.error);
    const rows = z.array(attemptRow).safeParse(attempts.data);
    if (!rows.success) return mapPaymentError({ code: "XX000", message: "", details: "" });
    const ids = rows.data.map((a) => a.id);
    const [refunds, events] = ids.length
      ? await Promise.all([
          client
            .from("payment_refunds")
            .select(
              "id, attempt_id, amount_minor::text, currency, reason, state, provider_refund_reference, last_code, requested_by, created_at",
            )
            .eq("property_id", propertyId)
            .in("attempt_id", ids)
            .order("created_at"),
          client
            .from("payment_events")
            .select(
              "id, attempt_id, event_type, evidence, outcome, amount_minor::text, currency, received_at",
            )
            .eq("property_id", propertyId)
            .in("attempt_id", ids)
            .order("received_at"),
        ])
      : [
          { data: [], error: null },
          { data: [], error: null },
        ];
    if (refunds.error) return mapPaymentError(refunds.error);
    if (events.error) return mapPaymentError(events.error);
    const r = z.array(refundRow).safeParse(refunds.data);
    const e = z.array(eventRow).safeParse(events.data);
    if (!r.success || !e.success)
      return mapPaymentError({ code: "XX000", message: "", details: "" });
    return {
      status: "ok",
      data: rows.data.map((a) => ({
        id: a.id,
        folioId: a.folio_id,
        currency: a.currency,
        amountMinor: a.amount_minor,
        paidMinor: a.paid_minor,
        description: a.description,
        provider: a.provider,
        mode: a.mode,
        state: a.state as AttemptState,
        checkoutReference: a.checkout_reference,
        checkoutUrl: a.checkout_url,
        expiresAt: a.expires_at,
        lastCode: a.last_code,
        createdBy: a.created_by,
        createdAt: a.created_at,
        updatedAt: a.updated_at,
        refunds: r.data
          .filter((x) => x.attempt_id === a.id)
          .map((x) => ({
            id: x.id,
            amountMinor: x.amount_minor,
            currency: x.currency,
            reason: x.reason,
            state: x.state as RefundState,
            providerRefundReference: x.provider_refund_reference,
            lastCode: x.last_code,
            requestedBy: x.requested_by,
            createdAt: x.created_at,
          })),
        events: e.data
          .filter((x) => x.attempt_id === a.id)
          .map((x) => ({
            id: x.id,
            eventType: x.event_type,
            evidence: x.evidence,
            outcome: x.outcome,
            amountMinor: x.amount_minor,
            currency: x.currency,
            receivedAt: x.received_at,
          })),
      })),
    };
  }

  async function mutate(action: string, key: string, payload: Record<string, unknown>) {
    const { data, error } = await client.rpc("payments_mutate", {
      p_property_id: propertyId,
      p_action: action,
      p_idempotency_key: key,
      p_payload: payload as never,
    });
    if (error) return mapPaymentError(error);
    const parsed = mutationResult.safeParse(data);
    if (!parsed.success) return mapPaymentError({ code: "XX000", message: "", details: "" });
    return {
      status: "ok" as const,
      data: parsed.data as Record<string, unknown> & { replayed: boolean },
    };
  }

  /** Records the attempt (state `creating`, or `unconfigured` when no processor exists). */
  async function createAttempt(input: {
    idempotencyKey: string;
    folioId: string;
    amountMinor: string;
    currency: string;
    description: string;
    provider: string;
    accountRef: string;
    mode: "unconfigured" | "test" | "sandbox" | "live";
  }): Promise<OperationResult<{ attemptId: string; state: AttemptState; replayed: boolean }>> {
    const result = await mutate("create_attempt", input.idempotencyKey, {
      folio_id: input.folioId,
      amount_minor: input.amountMinor,
      currency: input.currency,
      description: input.description,
      provider: input.provider,
      account_ref: input.accountRef,
      mode: input.mode,
    });
    if (result.status !== "ok") return result;
    return {
      status: "ok",
      data: {
        attemptId: String(result.data.attempt_id),
        state: result.data.state as AttemptState,
        replayed: result.data.replayed,
      },
    };
  }

  /** Explicit staff refund request: queues a durable job; posts nothing until evidence. */
  async function requestRefund(input: {
    idempotencyKey: string;
    attemptId: string;
    amountMinor: string;
    reason: string;
  }): Promise<OperationResult<{ refundId: string; state: RefundState; replayed: boolean }>> {
    const result = await mutate("request_refund", input.idempotencyKey, {
      attempt_id: input.attemptId,
      amount_minor: input.amountMinor,
      reason: input.reason,
    });
    if (result.status !== "ok") return result;
    return {
      status: "ok",
      data: {
        refundId: String(result.data.refund_id),
        state: result.data.state as RefundState,
        replayed: result.data.replayed,
      },
    };
  }

  /** Whether a refund id is visible to this user in this property (RLS). */
  async function refundBelongsToProperty(refundId: string): Promise<boolean> {
    if (!z.uuid().safeParse(refundId).success) return false;
    const { data } = await client
      .from("payment_refunds")
      .select("id")
      .eq("property_id", propertyId)
      .eq("id", refundId)
      .maybeSingle();
    return Boolean(data);
  }

  return { listForReservation, createAttempt, requestRefund, refundBelongsToProperty };
}

export type PaymentService = ReturnType<typeof createPaymentService>;
