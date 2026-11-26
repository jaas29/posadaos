// Channels module public interface (P13): provider-neutral inbox/outbox contracts, keys,
// retry policy, the durable job store port and the queue service. No provider adapter lives
// here, and nothing here performs a business mutation.
import type { ChannelJob, OutboundAdapter, ProviderRegistry } from "./types";

export * from "./types";
export {
  ChannelKeyError,
  hashNormalized,
  hashRawPayload,
  inboxDedupeKey,
  inventoryScopeKey,
  isPayloadHash,
  outboxDedupeKey,
  type InboxKeyParts,
} from "./keys";
export {
  DEFAULT_LEASE_MS,
  DEFAULT_RETRY_POLICY,
  MAX_ATTEMPTS_LIMIT,
  MAX_LEASE_MS,
  MIN_LEASE_MS,
  OPERATOR_RETRYABLE,
  backoffDelayMs,
  clampLeaseMs,
  decideAfterAttempt,
  jobError,
  type AttemptDecision,
  type RetryPolicy,
} from "./policy";
export {
  CHANNEL_SCHEMA_PENDING_MESSAGE,
  createUnavailableChannelRepository,
  type ChannelJobRepository,
  type ChannelRepositoryMode,
  type ClaimRequest,
  type ClaimedJob,
  type EnqueueOutcome,
  type FinishOutcome,
  type LeaseTransition,
  type NewChannelJob,
  type OperatorAction,
  type ReconcileResolution,
  type StartDispatchOutcome,
} from "./repository";
export {
  createPostgresChannelRepository,
  mapJobRow,
  type SqlPool,
  type SqlQueryable,
  type SqlTransactionClient,
} from "./postgres-repository";
export {
  createChannelService,
  systemClock,
  type ChannelService,
  type ChannelServiceDeps,
  type Clock,
  type EnqueueReceipt,
} from "./service";

/**
 * Registry built from explicitly configured adapters, keyed by provider and account.
 * Anything not listed resolves to `unconfigured`, so missing configuration is never a success.
 */
export function createStaticProviderRegistry(
  entries: readonly { accountRef: string; adapter: OutboundAdapter }[],
): ProviderRegistry {
  const byKey = new Map(
    entries.map((e) => [`${e.adapter.provider}\u0000${e.accountRef}`, e.adapter]),
  );
  return {
    resolve(provider, accountRef) {
      const adapter = byKey.get(`${provider}\u0000${accountRef}`);
      return adapter ? { status: "available", adapter } : { status: "unconfigured" };
    },
  };
}

/** Log-safe job summary: identifiers and state only, never payload/normalized/payloadRef. */
export function describeJobForLog(job: ChannelJob): string {
  return [
    `job=${job.id}`,
    `dir=${job.direction}`,
    `kind=${job.kind}`,
    `provider=${job.provider}`,
    `state=${job.state}`,
    `attempts=${job.attempts}/${job.maxAttempts}`,
    `corr=${job.correlationId}`,
    job.lastError ? `code=${job.lastError.code}` : null,
  ]
    .filter(Boolean)
    .join(" ");
}
