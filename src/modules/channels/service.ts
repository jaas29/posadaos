// Channel queue service: the public entry points for provider endpoints (inbox), business
// modules (outbox) and the operator retry/reconciliation path. It never touches reservations,
// rates, messages, folios or provider records; it only stores and transitions durable jobs.
import type { Actor } from "@/contracts/access";
import type { OperationResult } from "@/contracts/result";
import { ChannelKeyError, inboxDedupeKey, isPayloadHash, outboxDedupeKey } from "./keys";
import {
  DEFAULT_RETRY_POLICY,
  MAX_ATTEMPTS_LIMIT,
  OPERATOR_RETRYABLE,
  type RetryPolicy,
} from "./policy";
import type { ChannelJobRepository, NewChannelJob, ReconcileResolution } from "./repository";
import {
  ATTENTION_STATES,
  REVISIONED_KINDS,
  type ChannelJob,
  type InboundEventEnvelope,
  type JobState,
  type OutboundDeliveryEnvelope,
} from "./types";

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export interface ChannelServiceDeps {
  repository: ChannelJobRepository;
  clock?: Clock;
  policy?: RetryPolicy;
}

export interface EnqueueReceipt {
  jobId: string;
  state: JobState;
  /** Exact replay of an existing job; nothing new was stored. */
  replayed: boolean;
}

const KIND_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const MAX_REASON = 500;
const MAX_NORMALIZED_BYTES = 64 * 1024;

function invalid(code: string, message: string, field?: string): OperationResult<never> {
  return { status: "validation", code, message, field };
}

const KEY_MESSAGES: Record<string, string> = {
  event_identity_required:
    "El evento no trae identificador ni referencia del proveedor; no puede deduplicarse.",
  event_version_required:
    "El evento trae referencia pero no versión del proveedor; no puede deduplicarse con seguridad.",
};

function validateCommon(env: {
  provider: string;
  accountRef: string;
  propertyId: string;
  kind: string;
  payloadVersion: number;
  payloadHash: string;
  correlationId: string;
  normalized: unknown;
}): OperationResult<never> | null {
  if (!env.propertyId?.trim())
    return invalid("property_required", "Falta la propiedad.", "propertyId");
  if (!KIND_PATTERN.test(env.kind ?? ""))
    return invalid("kind_invalid", "Tipo de trabajo no válido.", "kind");
  if (!Number.isInteger(env.payloadVersion) || env.payloadVersion < 1) {
    return invalid("payload_version_invalid", "Versión de contenido no válida.", "payloadVersion");
  }
  if (!isPayloadHash(env.payloadHash ?? "")) {
    return invalid("payload_hash_invalid", "Huella del contenido no válida.", "payloadHash");
  }
  if (!env.correlationId?.trim()) {
    return invalid(
      "correlation_required",
      "Falta el identificador de correlación.",
      "correlationId",
    );
  }
  if (!env.normalized || typeof env.normalized !== "object" || Array.isArray(env.normalized)) {
    return invalid("normalized_invalid", "Los datos normalizados no son válidos.", "normalized");
  }
  if (Buffer.byteLength(JSON.stringify(env.normalized)) > MAX_NORMALIZED_BYTES) {
    return invalid(
      "normalized_too_large",
      "Los datos normalizados exceden el tamaño permitido; guarde el contenido completo en almacenamiento privado.",
      "normalized",
    );
  }
  return null;
}

function keyFailure(error: unknown): OperationResult<never> {
  if (error instanceof ChannelKeyError) {
    return invalid(error.code, KEY_MESSAGES[error.code] ?? "Identificadores del canal no válidos.");
  }
  throw error;
}

function requireOperator(actor: Actor, propertyId: string): OperationResult<never> | null {
  if (actor.property.id !== propertyId || !actor.permissions.has("integrations.manage")) {
    return {
      status: "denied",
      code: "permission_denied",
      message: "No tiene permiso para gestionar los trabajos de canales de esta propiedad.",
    };
  }
  return null;
}

function cleanReason(reason: string): string | null {
  const trimmed = (reason ?? "").trim();
  return trimmed.length >= 3 && trimmed.length <= MAX_REASON ? trimmed : null;
}

export function createChannelService(deps: ChannelServiceDeps) {
  const { repository } = deps;
  const clock = deps.clock ?? systemClock;
  const policy = deps.policy ?? DEFAULT_RETRY_POLICY;

  /** Stores a verified, normalized provider event in the durable inbox. */
  async function ingestInbound(
    env: InboundEventEnvelope,
  ): Promise<OperationResult<EnqueueReceipt>> {
    const failure = validateCommon(env);
    if (failure) return failure;
    let dedupeKey: string;
    try {
      dedupeKey = inboxDedupeKey(env);
    } catch (error) {
      return keyFailure(error);
    }
    const job: NewChannelJob = {
      direction: "inbound",
      propertyId: env.propertyId,
      provider: env.provider,
      accountRef: env.accountRef,
      kind: env.kind,
      dedupeKey,
      payloadVersion: env.payloadVersion,
      payloadHash: env.payloadHash,
      payloadRef: env.payloadRef ?? null,
      normalized: env.normalized,
      correlationId: env.correlationId,
      causationId: env.causationId ?? null,
      revision: null,
      retrySafety: "provider_idempotent",
      maxAttempts: policy.maxAttempts,
      availableAt: env.receivedAt,
    };
    return receipt(await repository.enqueue(job, clock.now()));
  }

  /**
   * Queues outbound work. The database implementation must call this inside the business
   * transaction that created the work, so a rollback leaves no orphan delivery.
   */
  async function enqueueOutbound(
    env: OutboundDeliveryEnvelope,
  ): Promise<OperationResult<EnqueueReceipt & { superseded: boolean }>> {
    const failure = validateCommon(env);
    if (failure) return failure;
    if (REVISIONED_KINDS.has(env.kind)) {
      const rev = env.revision;
      if (
        !rev ||
        !rev.scopeKey?.trim() ||
        !Number.isSafeInteger(rev.sourceRevision) ||
        rev.sourceRevision < 0
      ) {
        return invalid(
          "source_revision_required",
          "La publicación de inventario/tarifas requiere el ámbito y la revisión de origen.",
          "revision",
        );
      }
    }
    const maxAttempts = env.maxAttempts ?? policy.maxAttempts;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS_LIMIT) {
      return invalid(
        "max_attempts_invalid",
        "Cantidad máxima de intentos no válida.",
        "maxAttempts",
      );
    }
    let dedupeKey: string;
    try {
      dedupeKey = outboxDedupeKey(env.provider, env.accountRef, env.idempotencyKey);
    } catch (error) {
      return keyFailure(error);
    }
    const now = clock.now();
    const result = await repository.enqueue(
      {
        direction: "outbound",
        propertyId: env.propertyId,
        provider: env.provider,
        accountRef: env.accountRef,
        kind: env.kind,
        dedupeKey,
        payloadVersion: env.payloadVersion,
        payloadHash: env.payloadHash,
        payloadRef: null,
        normalized: env.normalized,
        correlationId: env.correlationId,
        causationId: env.causationId ?? null,
        revision: env.revision ?? null,
        retrySafety: env.retrySafety,
        maxAttempts,
        availableAt: now,
      },
      now,
    );
    const base = receipt(result);
    if (base.status !== "ok") return base;
    return {
      status: "ok",
      data: {
        ...base.data,
        superseded: result.status === "ok" && result.data.status === "superseded",
      },
    };
  }

  function receipt(
    result: Awaited<ReturnType<ChannelJobRepository["enqueue"]>>,
  ): OperationResult<EnqueueReceipt> {
    if (result.status !== "ok") return result;
    const outcome = result.data;
    if (outcome.status === "conflict") {
      return {
        status: "conflict",
        code: "idempotency_key_reused",
        message:
          "La clave de deduplicación ya se usó con un contenido distinto; no se procesó y queda registrado para revisión.",
        details: { existingJobId: outcome.existingJobId },
      };
    }
    return {
      status: "ok",
      data: {
        jobId: outcome.job.id,
        state: outcome.job.state,
        replayed: outcome.status === "replayed",
      },
    };
  }

  async function listAttention(actor: Actor, limit = 100): Promise<OperationResult<ChannelJob[]>> {
    const denied = requireOperator(actor, actor.property.id);
    if (denied) return denied;
    return repository.listByState(actor.property.id, [...ATTENTION_STATES], Math.min(limit, 500));
  }

  async function loadForOperator(actor: Actor, jobId: string) {
    const denied = requireOperator(actor, actor.property.id);
    if (denied) return denied;
    return repository.get(actor.property.id, jobId);
  }

  /** Operator retry for failed/exhausted/parked jobs. Unknown outcomes must be reconciled. */
  async function operatorRetry(
    actor: Actor,
    jobId: string,
    reason: string,
    extraAttempts = 3,
  ): Promise<OperationResult<ChannelJob>> {
    const why = cleanReason(reason);
    if (!why) return invalid("reason_required", "Indique el motivo del reintento.", "reason");
    if (
      !Number.isInteger(extraAttempts) ||
      extraAttempts < 1 ||
      extraAttempts > MAX_ATTEMPTS_LIMIT
    ) {
      return invalid(
        "max_attempts_invalid",
        "Cantidad de intentos adicionales no válida.",
        "extraAttempts",
      );
    }
    const found = await loadForOperator(actor, jobId);
    if (found.status !== "ok") return found;
    if (found.data.state === "needs_reconciliation") {
      return invalid(
        "reconciliation_required",
        "El resultado externo es desconocido: concilie con el proveedor antes de reintentar.",
      );
    }
    if (!OPERATOR_RETRYABLE.has(found.data.state)) {
      return invalid(
        "job_not_retryable",
        "Este trabajo no está en un estado que permita reintentar.",
      );
    }
    return repository.operatorRetry(actor.property.id, jobId, extraAttempts, {
      actorId: actor.userId,
      reason: why,
      now: clock.now(),
    });
  }

  async function reconcile(
    actor: Actor,
    jobId: string,
    resolution: ReconcileResolution,
    reason: string,
  ): Promise<OperationResult<ChannelJob>> {
    const why = cleanReason(reason);
    if (!why)
      return invalid(
        "reason_required",
        "Indique la evidencia o el motivo de la conciliación.",
        "reason",
      );
    const found = await loadForOperator(actor, jobId);
    if (found.status !== "ok") return found;
    if (found.data.state !== "needs_reconciliation") {
      return invalid("job_not_reconcilable", "Este trabajo no está pendiente de conciliación.");
    }
    return repository.reconcile(actor.property.id, jobId, resolution, {
      actorId: actor.userId,
      reason: why,
      now: clock.now(),
    });
  }

  /** Re-enables parked jobs after the owner configures the provider/account or handler. */
  async function resumeProvider(
    actor: Actor,
    provider: string,
    accountRef: string,
    reason: string,
  ): Promise<OperationResult<{ resumed: number }>> {
    const denied = requireOperator(actor, actor.property.id);
    if (denied) return denied;
    const why = cleanReason(reason);
    if (!why) return invalid("reason_required", "Indique el motivo para reanudar.", "reason");
    return repository.resumeParked(actor.property.id, provider, accountRef, {
      actorId: actor.userId,
      reason: why,
      now: clock.now(),
    });
  }

  return {
    ingestInbound,
    enqueueOutbound,
    listAttention,
    operatorRetry,
    reconcile,
    resumeProvider,
  };
}

export type ChannelService = ReturnType<typeof createChannelService>;
