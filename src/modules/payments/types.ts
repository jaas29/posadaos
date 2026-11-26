// Provider-neutral payment contracts (P08). No processor shape appears here: an adapter maps
// its provider's API/events to these normalized types. Card numbers and CVC never exist in
// these types; guests enter them only on the provider's hosted page.
import type { OutboundAdapter } from "@/modules/channels";

export const ATTEMPT_STATES = [
  "unconfigured",
  "creating",
  "open",
  "unknown",
  "creation_failed",
  "declined",
  "expired",
  "paid",
  "partially_paid",
  "overpaid",
  "needs_review",
] as const;
export type AttemptState = (typeof ATTEMPT_STATES)[number];

export const REFUND_STATES = [
  "requested",
  "unconfigured",
  "submitted",
  "unknown",
  "succeeded",
  "failed",
] as const;
export type RefundState = (typeof REFUND_STATES)[number];

export const ATTEMPT_STATE_LABELS: Record<AttemptState | "abandoned", string> = {
  unconfigured: "Pendiente: sin procesador configurado (no se cobró nada)",
  creating: "Creando enlace…",
  open: "Enlace activo · esperando el pago",
  unknown: "Resultado desconocido · verifique con el procesador",
  creation_failed: "No se pudo crear el enlace",
  declined: "Pago rechazado (el huésped puede reintentar con el mismo enlace)",
  expired: "Vencido sin pago",
  paid: "Pagado · confirmado por el procesador",
  partially_paid: "Pago parcial confirmado por el procesador",
  overpaid: "Pagado de más · revise el monto",
  needs_review: "Requiere revisión: la moneda no coincide; no se registró el pago",
  abandoned: "Vencido sin confirmación · verifique con el procesador",
};

export const REFUND_STATE_LABELS: Record<RefundState, string> = {
  requested: "En cola · pendiente del procesador",
  unconfigured: "Pendiente: procesador no configurado (no se devolvió dinero)",
  submitted: "Enviado al procesador · pendiente de confirmación",
  unknown: "Resultado desconocido · verifique con el procesador",
  succeeded: "Reembolso confirmado por el procesador",
  failed: "Reembolso fallido · no se devolvió dinero",
};

/** States in which the provider may still report news; verification is offered. */
export const VERIFIABLE_STATES: ReadonlySet<AttemptState> = new Set([
  "creating",
  "open",
  "unknown",
  "declined",
  "expired",
  "partially_paid",
]);
export const REFUNDABLE_STATES: ReadonlySet<AttemptState> = new Set([
  "paid",
  "partially_paid",
  "overpaid",
]);

export type EvidenceType =
  | "checkout.created"
  | "checkout.failed"
  | "checkout.unknown"
  | "payment.succeeded"
  | "payment.failed"
  | "checkout.expired"
  | "refund.succeeded"
  | "refund.failed";

/**
 * One piece of authenticated provider evidence, normalized. Only whitelisted fields exist,
 * so anything else in a provider payload (including card data) is dropped before storage.
 */
export interface PaymentEvidence {
  eventId: string;
  type: EvidenceType;
  evidence: "webhook" | "verification" | "adapter_response";
  attemptId?: string;
  checkoutReference?: string;
  checkoutUrl?: string;
  expiresAt?: string;
  paymentReference?: string;
  refundId?: string;
  refundReference?: string;
  amountMinor?: string;
  currency?: string;
  code?: string;
  occurredAt?: string;
}

export type CheckoutCreation =
  | { kind: "created"; reference: string; url: string; expiresAt: string }
  | { kind: "failed"; code: string }
  /** Timeout / connection loss: the provider may or may not have created it. */
  | { kind: "unknown"; code: string };

/** Server-side verification result (authenticated call made by our server). */
export type CheckoutLookup =
  | {
      kind: "found";
      reference: string;
      url: string;
      expiresAt: string;
      status: "open" | "paid" | "declined" | "expired";
      payments: { reference: string; amountMinor: string; currency: string; occurredAt: string }[];
    }
  | { kind: "not_found" }
  | { kind: "unavailable"; code: string };

export type RefundLookup =
  | {
      kind: "found";
      reference: string;
      status: "succeeded" | "failed";
      amountMinor: string;
      currency: string;
    }
  | { kind: "not_found" }
  | { kind: "unavailable"; code: string };

export interface CheckoutRequest {
  attemptId: string;
  /** Durable attempt idempotency key; sent to the provider so a retry creates nothing new. */
  idempotencyKey: string;
  amountMinor: string;
  currency: string;
  description: string;
}

export type WebhookVerification =
  { ok: true; evidence: PaymentEvidence } | { ok: false; status: number; code: string };

/** What a processor integration must provide. */
export interface PaymentProviderAdapter {
  readonly provider: string;
  readonly mode: "test" | "sandbox" | "live";
  createCheckout(request: CheckoutRequest): Promise<CheckoutCreation>;
  /** Looks up by our idempotency key (works even when creation timed out). */
  lookupCheckout(idempotencyKey: string): Promise<CheckoutLookup>;
  lookupRefund(requestKey: string): Promise<RefundLookup>;
  /** Authenticates and normalizes one webhook request. Nothing is stored before `ok`. */
  verifyWebhook(input: {
    rawBody: string;
    headers: { get(name: string): string | null };
    now: Date;
  }): WebhookVerification;
  /** P13 outbound adapter for `payment.refund` jobs. */
  readonly refundAdapter: OutboundAdapter;
}
