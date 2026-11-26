// Bounded retry/backoff and lease policy, plus the pure decision that maps one attempt's
// outcome to the next job state. Repositories (memory or SQL) apply the decision atomically.
import type { ChannelJob, HandlerOutcome, JobError, JobState, ParkReason } from "./types";

export interface RetryPolicy {
  /** Default dispatch attempts per job when the envelope does not set one. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Lease grants without a recorded outcome before the job is exhausted (crash loops). */
  maxClaims: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 8,
  baseDelayMs: 5_000,
  maxDelayMs: 15 * 60_000,
  maxClaims: 24,
};

export const MAX_ATTEMPTS_LIMIT = 20;
export const MIN_LEASE_MS = 1_000;
export const MAX_LEASE_MS = 5 * 60_000;
export const DEFAULT_LEASE_MS = 60_000;

export function clampLeaseMs(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_LEASE_MS;
  return Math.min(MAX_LEASE_MS, Math.max(MIN_LEASE_MS, Math.round(ms)));
}

/**
 * Exponential backoff with equal jitter: half the window is fixed, half random.
 * `attempt` is the attempt that just failed (1-based). `random` is injectable for tests.
 */
export function backoffDelayMs(
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  random: () => number = Math.random,
): number {
  const exponent = Math.max(0, Math.min(attempt - 1, 30));
  const window = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** exponent);
  const r = Math.min(1, Math.max(0, random()));
  return Math.round(window / 2 + (window / 2) * r);
}

// Spanish operator text. Codes stay stable; messages never contain provider or guest text.
const ERROR_TEXT: Record<string, string> = {
  handler_exception: "El procesamiento falló de forma inesperada; se reintentará.",
  lease_expired_after_dispatch:
    "El trabajador se detuvo después de iniciar el envío; el resultado externo es desconocido y requiere conciliación.",
  prior_outcome_unknown_unsafe_adapter:
    "Un envío anterior tiene resultado desconocido y el adaptador actual no garantiza envíos idempotentes (o no está disponible); requiere conciliación antes de reenviar.",
  lease_recovery_limit:
    "El trabajo se reclamó demasiadas veces sin registrar un resultado; requiere revisión.",
  provider_unconfigured:
    "El canal o la cuenta del proveedor no está configurado; el trabajo queda en espera sin enviarse.",
  capability_unsupported:
    "El proveedor configurado no admite esta operación; el trabajo queda en espera sin enviarse.",
  handler_missing:
    "No hay un módulo registrado para procesar este tipo de evento; queda en espera sin procesarse.",
  superseded: "Existe una revisión más reciente para el mismo producto; no se enviará esta.",
};

export function jobError(code: string, kind?: HandlerOutcome["kind"]): JobError {
  const fallback =
    kind === "unknown"
      ? "No se pudo confirmar el resultado con el proveedor; requiere conciliación antes de reintentar."
      : kind === "terminal"
        ? "El proveedor o el módulo rechazó el trabajo; requiere revisión antes de reintentar."
        : "Falla temporal; se reintentará automáticamente.";
  return { code, message: ERROR_TEXT[code] ?? fallback };
}

export type AttemptDecision =
  | { state: "succeeded"; externalRef: string | null }
  /** `outcomeUnknown`: this attempt's external outcome is unknown (sets the sticky marker). */
  | { state: "pending"; availableAt: Date; error: JobError; outcomeUnknown: boolean }
  | { state: "needs_reconciliation"; error: JobError }
  | { state: "failed"; error: JobError }
  | { state: "exhausted"; error: JobError }
  | { state: "parked"; parkReason: ParkReason; error: JobError };

export function decideAfterAttempt(
  job: Pick<ChannelJob, "attempts" | "maxAttempts" | "retrySafety" | "direction"> &
    Partial<Pick<ChannelJob, "priorOutcomeUnknown">>,
  outcome: HandlerOutcome,
  now: Date,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  random: () => number = Math.random,
): AttemptDecision {
  const budgetLeft = job.attempts < job.maxAttempts;
  // An outbound job whose earlier outcome is still unknown is never "exhausted": the effect may
  // have happened, so running out of budget hands it to reconciliation instead.
  const unresolvedOutbound = job.direction === "outbound" && job.priorOutcomeUnknown === true;
  const retryAt = (hintMs?: number) => {
    const delay = Math.max(
      backoffDelayMs(job.attempts, policy, random),
      Math.min(policy.maxDelayMs, Math.max(0, hintMs ?? 0)),
    );
    return new Date(now.getTime() + delay);
  };
  switch (outcome.kind) {
    case "succeeded":
      return { state: "succeeded", externalRef: outcome.externalRef ?? null };
    case "terminal":
      return { state: "failed", error: jobError(outcome.code, "terminal") };
    case "provider_unavailable":
      return {
        state: "parked",
        parkReason: outcome.code,
        error: jobError(outcome.code, "provider_unavailable"),
      };
    case "retryable":
      return budgetLeft
        ? {
            state: "pending",
            availableAt: retryAt(outcome.retryAfterMs),
            error: jobError(outcome.code),
            outcomeUnknown: false,
          }
        : unresolvedOutbound
          ? { state: "needs_reconciliation", error: jobError(outcome.code, "unknown") }
          : { state: "exhausted", error: jobError(outcome.code) };
    case "unknown": {
      // Inbound handlers call idempotent domain operations; outbound effects may repeat only
      // when the provider deduplicates by our key. Everything else must be reconciled.
      const repeatable = job.direction === "inbound" || job.retrySafety === "provider_idempotent";
      if (!repeatable)
        return { state: "needs_reconciliation", error: jobError(outcome.code, "unknown") };
      return budgetLeft
        ? {
            state: "pending",
            availableAt: retryAt(),
            error: jobError(outcome.code, "unknown"),
            outcomeUnknown: true,
          }
        : { state: "needs_reconciliation", error: jobError(outcome.code, "unknown") };
    }
  }
}

/** States from which an operator retry is allowed (reconciliation has its own path). */
export const OPERATOR_RETRYABLE: ReadonlySet<JobState> = new Set(["failed", "exhausted", "parked"]);
