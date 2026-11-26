// SIMULATED TEST PROVIDER (P08). A local stand-in for a payment processor so the whole
// collection/refund boundary can be exercised without any real provider, card or money:
//   * hosted checkout page at /pago/simulado/<reference> (no card fields at all);
//   * its own records in payment_test_checkouts / payment_test_refunds (trusted local
//     connection only);
//   * signed webhooks (HMAC, see signature.ts) delivered to this app's webhook route;
//   * server-side lookups by our idempotency keys, used for reconciliation.
// Fault injection (timeouts) exists for tests. It is never a real processor and is refused
// when POSADA_ENV_MODE=live (config.ts).
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { HandlerOutcome, OutboundAdapter, SqlQueryable } from "@/modules/channels";
import { REFUND_KIND, SIMULATED_PROVIDER, type PaymentConfig } from "./config";
import {
  PAYMENT_SIGNATURE_HEADER,
  PAYMENT_TIMESTAMP_HEADER,
  signPaymentPayload,
  verifyPaymentSignature,
} from "./signature";
import type {
  CheckoutLookup,
  PaymentEvidence,
  PaymentProviderAdapter,
  RefundLookup,
  WebhookVerification,
} from "./types";

type SimulatedConfig = Extract<PaymentConfig, { state: "configured" }>;

export interface SimulatedFaults {
  /** Create the checkout at the "provider" but lose the response (timeout). */
  createTimeout?: boolean;
  /** Accept the refund at the "provider" but lose the response (timeout). */
  refundTimeout?: boolean;
  /** Do not send webhooks automatically (tests deliver them explicitly). */
  suppressWebhooks?: boolean;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number }>;

const hex = () => randomBytes(16).toString("hex");
export const MAX_WEBHOOK_BYTES = 64 * 1024;

const webhookSchema = z.object({
  id: z.string().regex(/^evt_[a-f0-9]{32}$/),
  type: z.enum([
    "payment.succeeded",
    "payment.failed",
    "checkout.expired",
    "refund.succeeded",
    "refund.failed",
  ]),
  data: z.object({
    checkout_reference: z.string().regex(/^simcs_[a-f0-9]{32}$/),
    payment_reference: z
      .string()
      .regex(/^simpay_[a-f0-9]{32}$/)
      .optional(),
    refund_reference: z
      .string()
      .regex(/^simre_[a-f0-9]{32}$/)
      .optional(),
    refund_request_key: z
      .string()
      .regex(/^refund:[0-9a-f-]{36}$/)
      .optional(),
    amount_minor: z
      .string()
      .regex(/^[1-9]\d{0,18}$/)
      .optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    code: z
      .string()
      .regex(/^[a-z_]{1,60}$/)
      .optional(),
    occurred_at: z.iso.datetime().optional(),
  }),
});
export type SimulatedWebhookBody = z.infer<typeof webhookSchema>;

/** Signed request exactly as the simulated provider sends it. */
export function signSimulatedWebhook(secret: string, body: SimulatedWebhookBody, now = new Date()) {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(now.getTime() / 1000));
  return {
    body: raw,
    headers: {
      "content-type": "application/json",
      [PAYMENT_TIMESTAMP_HEADER]: ts,
      [PAYMENT_SIGNATURE_HEADER]: signPaymentPayload(secret, ts, raw),
    },
  };
}

export function newEventId() {
  return `evt_${hex()}`;
}

/** Maps a verified simulated webhook to normalized evidence (whitelisted fields only). */
export function simulatedEvidence(body: SimulatedWebhookBody): PaymentEvidence {
  const d = body.data;
  return {
    eventId: body.id,
    type: body.type,
    evidence: "webhook",
    checkoutReference: d.checkout_reference,
    paymentReference: d.payment_reference,
    refundReference: d.refund_reference,
    refundId: d.refund_request_key?.slice("refund:".length),
    amountMinor: d.amount_minor,
    currency: d.currency,
    code: d.code,
    occurredAt: d.occurred_at,
  };
}

interface CheckoutRow {
  reference: string;
  request_key: string;
  amount_minor: string;
  currency: string;
  description: string;
  status: "open" | "paid" | "declined" | "expired";
  payments: { reference: string; amount_minor: string; currency: string; occurred_at: string }[];
  expires_at: Date | string;
}

export interface HostedCheckoutView {
  reference: string;
  amountMinor: string;
  currency: string;
  description: string;
  status: "open" | "paid" | "declined" | "expired";
  expiresAt: string;
}

export function createSimulatedProvider(input: {
  sql: SqlQueryable;
  config: SimulatedConfig;
  fetch?: FetchLike;
  faults?: SimulatedFaults;
}): PaymentProviderAdapter & {
  getHostedCheckout(reference: string): Promise<HostedCheckoutView | null>;
  completeHostedCheckout(
    reference: string,
    outcome: "approve" | "decline",
    options?: { amountMinor?: string; currency?: string },
  ): Promise<{ status: "done"; delivered: boolean } | { status: "not_open" | "not_found" }>;
  expireCheckout(reference: string): Promise<boolean>;
  sendWebhook(body: SimulatedWebhookBody): Promise<boolean>;
} {
  const { sql, config } = input;
  const faults = input.faults ?? {};
  const send: FetchLike = input.fetch ?? ((url, init) => fetch(url, init));

  async function sendWebhook(body: SimulatedWebhookBody): Promise<boolean> {
    if (faults.suppressWebhooks) return false;
    const signed = signSimulatedWebhook(config.webhookSecret, body);
    try {
      const res = await send(config.webhookUrl, {
        method: "POST",
        headers: signed.headers,
        body: signed.body,
      });
      return res.status >= 200 && res.status < 300;
    } catch {
      // A real provider retries; here staff can reconcile with "Verificar con el procesador".
      return false;
    }
  }

  async function row(where: string, value: string): Promise<CheckoutRow | null> {
    const { rows } = await sql.query(
      `select reference, request_key, amount_minor::text as amount_minor, currency, description,
              status, payments, expires_at
         from public.payment_test_checkouts where ${where} = $1`,
      [value],
    );
    return (rows[0] as CheckoutRow | undefined) ?? null;
  }

  const iso = (v: Date | string) => new Date(v).toISOString();

  const refundAdapter: OutboundAdapter = {
    provider: SIMULATED_PROVIDER,
    capabilities: { outboundKinds: new Set([REFUND_KIND]), idempotentDelivery: true },
    async deliver(job): Promise<HandlerOutcome> {
      const n = job.normalized as Record<string, unknown>;
      const requestKey = String(n.request_key ?? "");
      const checkoutRef = String(n.checkout_reference ?? "");
      const amount = String(n.amount_minor ?? "");
      const currency = String(n.currency ?? "");
      if (!/^refund:[0-9a-f-]{36}$/.test(requestKey) || !/^[1-9]\d{0,18}$/.test(amount)) {
        return { kind: "terminal", code: "refund_payload_invalid" };
      }
      const checkout = await row("reference", checkoutRef);
      if (!checkout) return { kind: "terminal", code: "refund_checkout_unknown" };
      // The provider deduplicates by our request key (idempotent delivery).
      const paid = checkout.payments.reduce((s, p) => s + BigInt(p.amount_minor), 0n);
      const { rows: done } = await sql.query(
        `select coalesce(sum(amount_minor), 0)::text as total from public.payment_test_refunds
          where checkout_reference = $1 and status = 'succeeded' and request_key <> $2`,
        [checkoutRef, requestKey],
      );
      const refunded = BigInt((done[0] as { total: string }).total);
      const status =
        currency === checkout.currency && BigInt(amount) <= paid - refunded
          ? "succeeded"
          : "failed";
      await sql.query(
        `insert into public.payment_test_refunds (reference, request_key, checkout_reference,
            amount_minor, currency, status)
          values ($1, $2, $3, $4::bigint, $5, $6) on conflict (request_key) do nothing`,
        [`simre_${hex()}`, requestKey, checkoutRef, amount, currency, status],
      );
      const stored = (
        await sql.query(
          "select reference, status from public.payment_test_refunds where request_key = $1",
          [requestKey],
        )
      ).rows[0] as { reference: string; status: "succeeded" | "failed" };
      if (faults.refundTimeout) return { kind: "unknown", code: "provider_timeout" };
      await sendWebhook({
        id: newEventId(),
        type: stored.status === "succeeded" ? "refund.succeeded" : "refund.failed",
        data: {
          checkout_reference: checkoutRef,
          refund_reference: stored.reference,
          refund_request_key: requestKey as `refund:${string}`,
          amount_minor: amount,
          currency,
          code: stored.status === "failed" ? "refund_rejected" : undefined,
          occurred_at: new Date().toISOString(),
        },
      });
      return stored.status === "succeeded"
        ? { kind: "succeeded", externalRef: stored.reference }
        : { kind: "terminal", code: "refund_rejected" };
    },
  };

  return {
    provider: SIMULATED_PROVIDER,
    mode: "test",
    refundAdapter,
    sendWebhook,

    async createCheckout(request) {
      const reference = `simcs_${hex()}`;
      await sql.query(
        `insert into public.payment_test_checkouts (reference, account_ref, request_key,
            amount_minor, currency, description, status, expires_at)
          values ($1, $2, $3, $4::bigint, $5, $6, 'open', now() + make_interval(mins => $7))
          on conflict (request_key) do nothing`,
        [
          reference,
          config.accountRef,
          request.idempotencyKey,
          request.amountMinor,
          request.currency,
          request.description,
          config.checkoutTtlMinutes,
        ],
      );
      if (faults.createTimeout) return { kind: "unknown", code: "provider_timeout" };
      const stored = await row("request_key", request.idempotencyKey);
      if (!stored) return { kind: "failed", code: "checkout_not_created" };
      return {
        kind: "created",
        reference: stored.reference,
        url: `/pago/simulado/${stored.reference}`,
        expiresAt: iso(stored.expires_at),
      };
    },

    async lookupCheckout(idempotencyKey): Promise<CheckoutLookup> {
      await sql.query(
        `update public.payment_test_checkouts set status = 'expired'
          where request_key = $1 and status in ('open', 'declined') and expires_at <= now()
            and jsonb_array_length(payments) = 0`,
        [idempotencyKey],
      );
      const stored = await row("request_key", idempotencyKey);
      if (!stored) return { kind: "not_found" };
      return {
        kind: "found",
        reference: stored.reference,
        url: `/pago/simulado/${stored.reference}`,
        expiresAt: iso(stored.expires_at),
        status: stored.status,
        payments: stored.payments.map((p) => ({
          reference: p.reference,
          amountMinor: p.amount_minor,
          currency: p.currency,
          occurredAt: p.occurred_at,
        })),
      };
    },

    async lookupRefund(requestKey): Promise<RefundLookup> {
      const { rows } = await sql.query(
        `select reference, status, amount_minor::text as amount_minor, currency
           from public.payment_test_refunds where request_key = $1`,
        [requestKey],
      );
      const r = rows[0] as
        | {
            reference: string;
            status: "succeeded" | "failed";
            amount_minor: string;
            currency: string;
          }
        | undefined;
      return r
        ? {
            kind: "found",
            reference: r.reference,
            status: r.status,
            amountMinor: r.amount_minor,
            currency: r.currency,
          }
        : { kind: "not_found" };
    },

    verifyWebhook({ rawBody, headers, now }): WebhookVerification {
      if (Buffer.byteLength(rawBody) > MAX_WEBHOOK_BYTES) {
        return { ok: false, status: 413, code: "payload_too_large" };
      }
      const check = verifyPaymentSignature({
        secret: config.webhookSecret,
        rawBody,
        timestamp: headers.get(PAYMENT_TIMESTAMP_HEADER),
        signature: headers.get(PAYMENT_SIGNATURE_HEADER),
        now,
      });
      if (!check.ok) return { ok: false, status: 401, code: check.code };
      let json: unknown;
      try {
        json = JSON.parse(rawBody);
      } catch {
        return { ok: false, status: 400, code: "payload_invalid" };
      }
      const parsed = webhookSchema.safeParse(json);
      if (!parsed.success) return { ok: false, status: 422, code: "payload_invalid" };
      return { ok: true, evidence: simulatedEvidence(parsed.data) };
    },

    async getHostedCheckout(reference) {
      if (!/^simcs_[a-f0-9]{32}$/.test(reference)) return null;
      const stored = await row("reference", reference);
      if (!stored) return null;
      const expired = stored.status === "open" && new Date(stored.expires_at) <= new Date();
      return {
        reference: stored.reference,
        amountMinor: stored.amount_minor,
        currency: stored.currency,
        description: stored.description,
        status: expired ? "expired" : stored.status,
        expiresAt: iso(stored.expires_at),
      };
    },

    async completeHostedCheckout(reference, outcome, options = {}) {
      const stored = await row("reference", reference);
      if (!stored) return { status: "not_found" };
      if (
        (stored.status !== "open" && stored.status !== "declined") ||
        new Date(stored.expires_at) <= new Date()
      ) {
        return { status: "not_open" };
      }
      const now = new Date().toISOString();
      if (outcome === "decline") {
        await sql.query(
          "update public.payment_test_checkouts set status = 'declined' where reference = $1",
          [reference],
        );
        const delivered = await sendWebhook({
          id: newEventId(),
          type: "payment.failed",
          data: { checkout_reference: reference, code: "card_declined", occurred_at: now },
        });
        return { status: "done", delivered };
      }
      const payment = {
        reference: `simpay_${hex()}`,
        amount_minor: options.amountMinor ?? stored.amount_minor,
        currency: options.currency ?? stored.currency,
        occurred_at: now,
      };
      await sql.query(
        `update public.payment_test_checkouts set status = 'paid', payments = payments || $2::jsonb
          where reference = $1`,
        [reference, JSON.stringify([payment])],
      );
      const delivered = await sendWebhook({
        id: newEventId(),
        type: "payment.succeeded",
        data: {
          checkout_reference: reference,
          payment_reference: payment.reference,
          amount_minor: payment.amount_minor,
          currency: payment.currency,
          occurred_at: now,
        },
      });
      return { status: "done", delivered };
    },

    async expireCheckout(reference) {
      const { rows } = await sql.query(
        `update public.payment_test_checkouts set status = 'expired', expires_at = least(expires_at, now())
          where reference = $1 and status in ('open', 'declined') returning reference`,
        [reference],
      );
      return rows.length > 0;
    },
  };
}

export type SimulatedProvider = ReturnType<typeof createSimulatedProvider>;
