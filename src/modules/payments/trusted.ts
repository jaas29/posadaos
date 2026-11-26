// Trusted provider boundary (P08). Everything a PROVIDER says about a payment enters through
// applyEvidence -> private.payments_apply_evidence over the trusted server connection; staff
// browsers cannot reach it. The flows below turn adapter responses, signed webhooks and
// server-side verification calls into evidence. A redirect never calls anything here.
import type { SqlQueryable } from "@/modules/channels";
import type { AttemptState, PaymentEvidence, PaymentProviderAdapter, RefundState } from "./types";

export interface EvidenceResult {
  outcome:
    "applied" | "duplicate_payment" | "stale_ignored" | "currency_mismatch" | "amount_mismatch";
  attemptId: string;
  state: AttemptState;
  entryId: string | null;
  replayed: boolean;
}

export type ApplyOutcome =
  | { status: "ok"; data: EvidenceResult }
  | { status: "unknown_reference" }
  | { status: "invalid"; code: string }
  | { status: "store_unavailable" };

function toDb(e: PaymentEvidence) {
  return {
    event_id: e.eventId,
    type: e.type,
    evidence: e.evidence,
    attempt_id: e.attemptId,
    checkout_reference: e.checkoutReference,
    checkout_url: e.checkoutUrl,
    expires_at: e.expiresAt,
    payment_reference: e.paymentReference,
    refund_id: e.refundId,
    refund_reference: e.refundReference,
    amount_minor: e.amountMinor,
    currency: e.currency,
    code: e.code,
    occurred_at: e.occurredAt,
  };
}

/** Applies one piece of authenticated provider evidence (idempotent per event id). */
export async function applyEvidence(
  sql: SqlQueryable,
  provider: string,
  evidence: PaymentEvidence,
  actorId: string | null = null,
): Promise<ApplyOutcome> {
  try {
    const { rows } = await sql.query(
      "select private.payments_apply_evidence($1, $2::jsonb, $3) as r",
      [provider, JSON.stringify(toDb(evidence)), actorId],
    );
    const r = (rows[0] as { r: Record<string, unknown> }).r;
    return {
      status: "ok",
      data: {
        outcome: r.outcome as EvidenceResult["outcome"],
        attemptId: String(r.attempt_id),
        state: r.state as AttemptState,
        entryId: (r.entry_id as string | null) ?? null,
        replayed: Boolean(r.replayed),
      },
    };
  } catch (error) {
    const e = error as { code?: string; message?: string; detail?: string };
    if (e.code === "PT404") return { status: "unknown_reference" };
    if (e.code === "PT422") return { status: "invalid", code: e.detail ?? "evidence_invalid" };
    return { status: "store_unavailable" };
  }
}

export interface TrustedAttempt {
  id: string;
  propertyId: string;
  provider: string;
  state: AttemptState;
  amountMinor: string;
  currency: string;
  description: string;
  idempotencyKey: string;
  checkoutReference: string | null;
  checkoutUrl: string | null;
  expiresAt: string | null;
  paidMinor: string;
}

const ATTEMPT_COLUMNS = `id, property_id, provider, state, amount_minor::text as amount_minor,
  currency, description, idempotency_key, checkout_reference, checkout_url,
  expires_at, paid_minor::text as paid_minor`;

function mapAttempt(row: Record<string, unknown>): TrustedAttempt {
  return {
    id: String(row.id),
    propertyId: String(row.property_id),
    provider: String(row.provider),
    state: row.state as AttemptState,
    amountMinor: String(row.amount_minor),
    currency: String(row.currency),
    description: String(row.description),
    idempotencyKey: String(row.idempotency_key),
    checkoutReference: (row.checkout_reference as string | null) ?? null,
    checkoutUrl: (row.checkout_url as string | null) ?? null,
    expiresAt: row.expires_at ? new Date(row.expires_at as string).toISOString() : null,
    paidMinor: String(row.paid_minor),
  };
}

export async function loadAttempt(
  sql: SqlQueryable,
  attemptId: string,
  propertyId: string,
): Promise<TrustedAttempt | null> {
  if (!/^[0-9a-f-]{36}$/i.test(attemptId)) return null;
  const { rows } = await sql.query(
    `select ${ATTEMPT_COLUMNS} from public.payment_attempts where id = $1 and property_id = $2`,
    [attemptId, propertyId],
  );
  return rows[0] ? mapAttempt(rows[0] as Record<string, unknown>) : null;
}

/** Guest-facing return page: state only (no guest data), looked up by checkout reference. */
export async function attemptStateByReference(
  sql: SqlQueryable,
  provider: string,
  reference: string,
): Promise<{ state: AttemptState; amountMinor: string; currency: string } | null> {
  const { rows } = await sql.query(
    `select state, amount_minor::text as amount_minor, currency from public.payment_attempts
      where provider = $1 and checkout_reference = $2`,
    [provider, reference],
  );
  const row = rows[0] as
    { state: AttemptState; amount_minor: string; currency: string } | undefined;
  return row ? { state: row.state, amountMinor: row.amount_minor, currency: row.currency } : null;
}

const CREATE_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Asks the provider for the hosted checkout of an attempt in state `creating` and records
 * the adapter response. A timeout or exception leaves the attempt `unknown` (never assumed
 * created or failed); `verifyAttempt` reconciles it later by idempotency key.
 */
export async function completeCheckoutCreation(
  sql: SqlQueryable,
  adapter: PaymentProviderAdapter,
  attempt: TrustedAttempt,
  options: { timeoutMs?: number } = {},
): Promise<ApplyOutcome> {
  let creation;
  try {
    creation = await withTimeout(
      adapter.createCheckout({
        attemptId: attempt.id,
        idempotencyKey: attempt.idempotencyKey,
        amountMinor: attempt.amountMinor,
        currency: attempt.currency,
        description: attempt.description,
      }),
      options.timeoutMs ?? CREATE_TIMEOUT_MS,
    );
  } catch {
    creation = { kind: "unknown" as const, code: "provider_error" };
  }
  if (creation === "timeout") creation = { kind: "unknown" as const, code: "provider_timeout" };
  if (creation.kind === "created") {
    return applyEvidence(sql, adapter.provider, {
      eventId: `checkout-created:${attempt.id}`,
      type: "checkout.created",
      evidence: "adapter_response",
      attemptId: attempt.id,
      checkoutReference: creation.reference,
      checkoutUrl: creation.url,
      expiresAt: creation.expiresAt,
    });
  }
  if (creation.kind === "failed") {
    return applyEvidence(sql, adapter.provider, {
      eventId: `checkout-failed:${attempt.id}`,
      type: "checkout.failed",
      evidence: "adapter_response",
      attemptId: attempt.id,
      code: creation.code,
    });
  }
  return applyEvidence(sql, adapter.provider, {
    eventId: `checkout-unknown:${attempt.id}:${crypto.randomUUID()}`,
    type: "checkout.unknown",
    evidence: "adapter_response",
    attemptId: attempt.id,
    code: creation.code,
  });
}

export type VerifyOutcome =
  | { status: "ok"; state: AttemptState; applied: number }
  | { status: "unavailable"; code: string }
  | { status: "store_unavailable" };

/**
 * Server-side verification call (reconciliation of unknown/abandoned/expired attempts).
 * Each verified payment is applied with an event id derived from its provider reference, so
 * a payment already applied from a webhook is never posted again.
 */
export async function verifyAttempt(
  sql: SqlQueryable,
  adapter: PaymentProviderAdapter,
  attempt: TrustedAttempt,
  actorId: string | null,
): Promise<VerifyOutcome> {
  const lookup = await adapter.lookupCheckout(attempt.idempotencyKey).catch(() => ({
    kind: "unavailable" as const,
    code: "provider_error",
  }));
  if (lookup.kind === "unavailable") return { status: "unavailable", code: lookup.code };
  const steps: PaymentEvidence[] = [];
  if (lookup.kind === "not_found") {
    if (attempt.state === "creating" || attempt.state === "unknown") {
      steps.push({
        eventId: `verify:not-found:${attempt.id}`,
        type: "checkout.failed",
        evidence: "verification",
        attemptId: attempt.id,
        code: "not_found_at_provider",
      });
    }
  } else {
    if (!attempt.checkoutReference) {
      steps.push({
        eventId: `checkout-created:${attempt.id}`,
        type: "checkout.created",
        evidence: "verification",
        attemptId: attempt.id,
        checkoutReference: lookup.reference,
        checkoutUrl: lookup.url,
        expiresAt: lookup.expiresAt,
      });
    }
    for (const p of lookup.payments) {
      steps.push({
        eventId: `verify:pay:${p.reference}`,
        type: "payment.succeeded",
        evidence: "verification",
        checkoutReference: lookup.reference,
        paymentReference: p.reference,
        amountMinor: p.amountMinor,
        currency: p.currency,
        occurredAt: p.occurredAt,
      });
    }
    if (lookup.status === "expired") {
      steps.push({
        eventId: `verify:expired:${lookup.reference}`,
        type: "checkout.expired",
        evidence: "verification",
        checkoutReference: lookup.reference,
      });
    }
    if (lookup.status === "declined") {
      steps.push({
        eventId: `verify:declined:${lookup.reference}`,
        type: "payment.failed",
        evidence: "verification",
        checkoutReference: lookup.reference,
        code: "payment_declined",
      });
    }
  }
  let state = attempt.state;
  let applied = 0;
  for (const step of steps) {
    const result = await applyEvidence(sql, adapter.provider, step, actorId);
    if (result.status === "store_unavailable") return { status: "store_unavailable" };
    if (result.status === "ok") {
      state = result.data.state;
      if (result.data.outcome === "applied" && !result.data.replayed) applied += 1;
    }
  }
  return { status: "ok", state, applied };
}

export type RefundVerifyOutcome =
  | { status: "ok"; state: RefundState | null; applied: boolean }
  | { status: "not_found" }
  | { status: "unavailable"; code: string }
  | { status: "store_unavailable" };

/** Server-side verification of one refund request (reconciles unknown/submitted refunds). */
export async function verifyRefund(
  sql: SqlQueryable,
  adapter: PaymentProviderAdapter,
  refundId: string,
  actorId: string | null,
): Promise<RefundVerifyOutcome> {
  const lookup = await adapter.lookupRefund(`refund:${refundId}`).catch(() => ({
    kind: "unavailable" as const,
    code: "provider_error",
  }));
  if (lookup.kind === "unavailable") return { status: "unavailable", code: lookup.code };
  if (lookup.kind === "not_found") return { status: "not_found" };
  const result = await applyEvidence(
    sql,
    adapter.provider,
    {
      eventId: `verify:refund:${lookup.reference}`,
      type: lookup.status === "succeeded" ? "refund.succeeded" : "refund.failed",
      evidence: "verification",
      refundId,
      refundReference: lookup.reference,
      amountMinor: lookup.amountMinor,
      currency: lookup.currency,
      code: lookup.status === "failed" ? "refund_failed" : undefined,
    },
    actorId,
  );
  if (result.status === "store_unavailable") return { status: "store_unavailable" };
  const { rows } = await sql.query("select state from public.payment_refunds where id = $1", [
    refundId,
  ]);
  return {
    status: "ok",
    state: ((rows[0] as { state?: RefundState } | undefined)?.state ?? null) as RefundState | null,
    applied: result.status === "ok" && result.data.outcome === "applied" && !result.data.replayed,
  };
}
