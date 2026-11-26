// Provider-neutral channel job contracts (P13). Official provider shapes never appear here:
// a provider adapter maps them to these normalized envelopes, and domain modules own every
// business mutation (ARCHITECTURE sections 6–7). Nothing in this file talks to a provider.

/** Stable provider identifier. Values are configuration, not proof of a working integration. */
export type ChannelProvider = string;

export type JobDirection = "inbound" | "outbound";

/**
 * Durable job lifecycle.
 * - `pending`: ready once `availableAt` has passed (first attempt or scheduled retry).
 * - `leased`: one worker holds an expiring lease; an expired lease is recoverable.
 * - `succeeded`: the handler/adapter confirmed the effect.
 * - `needs_reconciliation`: the external outcome is unknown (timeout, connection loss, crash
 *   after dispatch). Never retried automatically unless the effect is provider-idempotent.
 * - `failed`: terminal rejection; an operator may retry after correcting the cause.
 * - `exhausted`: the bounded retry budget is used up; visible for operator action.
 * - `superseded`: a newer source revision for the same scope exists; never dispatched again.
 * - `parked`: provider/account not configured, capability unsupported or handler missing.
 *   No attempt is consumed; the job resumes when an operator re-enables the provider.
 */
export type JobState =
  | "pending"
  | "leased"
  | "succeeded"
  | "needs_reconciliation"
  | "failed"
  | "exhausted"
  | "superseded"
  | "parked";

export const TERMINAL_STATES: ReadonlySet<JobState> = new Set(["succeeded", "superseded"]);

/** States that require an operator decision (observable failures). */
export const ATTENTION_STATES: ReadonlySet<JobState> = new Set([
  "needs_reconciliation",
  "failed",
  "exhausted",
  "parked",
]);

/**
 * Whether repeating an outbound effect is safe.
 * - `provider_idempotent`: the provider deduplicates by our idempotency key, so an unknown
 *   outcome may be retried with the same key.
 * - `reconcile_first`: an unknown outcome must be reconciled before any new attempt.
 * Inbound jobs are always handled through idempotent domain operations.
 */
export type RetrySafety = "provider_idempotent" | "reconcile_first";

export type ParkReason = "provider_unconfigured" | "capability_unsupported" | "handler_missing";

/** Ordering scope for full-state outbound snapshots (inventory, rates, restrictions). */
export interface RevisionScope {
  /** Canonical key, e.g. from `inventoryScopeKey`. */
  scopeKey: string;
  /** Monotonic source revision of the snapshot carried by the job. */
  sourceRevision: number;
}

/** Safe error descriptor: a stable code plus Spanish operator text. Never raw provider text. */
export interface JobError {
  code: string;
  message: string;
}

export interface ChannelJob {
  id: string;
  direction: JobDirection;
  propertyId: string;
  provider: ChannelProvider;
  /** Opaque provider account/connection reference from trusted integration configuration. */
  accountRef: string;
  /** Normalized kind, e.g. `reservation.upsert`, `inventory.publish`, `message.send`. */
  kind: string;
  /** Inbox: provider-scoped deduplication key. Outbox: business idempotency key. */
  dedupeKey: string;
  payloadVersion: number;
  /** sha256 hex of the canonical payload; used for replay versus conflicting reuse. */
  payloadHash: string;
  /** Opaque reference to privately stored raw content (inbound). Never logged. */
  payloadRef: string | null;
  /** Minimized normalized data for the domain handler/adapter. Untrusted input. Never logged. */
  normalized: Readonly<Record<string, unknown>>;
  correlationId: string;
  /** Lineage: the job/event/business record that caused this job. */
  causationId: string | null;
  revision: RevisionScope | null;
  retrySafety: RetrySafety;
  state: JobState;
  parkReason: ParkReason | null;
  /** Dispatch attempts (handler/adapter invocations started). */
  attempts: number;
  maxAttempts: number;
  /** Lease grants, including grants that never reached dispatch; bounds crash loops. */
  claims: number;
  availableAt: Date;
  leaseOwner: string | null;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  /**
   * Set only while the CURRENT lease has started the external effect/handler. Cleared on every
   * transition back to `pending` (retry, release, operator retry, reconcile, resume) and on each
   * claim, so a crash before the next `startDispatch` is not mistaken for a prior effect.
   */
  dispatchStartedAt: Date | null;
  /**
   * Sticky: an earlier attempt's external outcome is unknown (timeout, connection loss, crash
   * after dispatch) and has not been resolved by success, `confirmed_delivered`, or
   * `confirmed_not_delivered`. An `abandon` decision preserves this guard because delivery stays
   * unknown.
   * While set, an outbound job may be dispatched again only through a currently resolved adapter
   * that declares idempotent delivery and with a job declared `provider_idempotent`; otherwise
   * it goes to `needs_reconciliation` without calling the adapter.
   */
  priorOutcomeUnknown: boolean;
  lastError: JobError | null;
  /** Provider reference returned on success (e.g. remote message id). */
  externalRef: string | null;
  supersededBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

/** Audit/history entry kept with each job transition (minimal data, no payload). */
export interface JobEvent {
  jobId: string;
  propertyId: string;
  at: Date;
  type:
    | "enqueued"
    | "replayed"
    | "dedupe_conflict"
    | "claimed"
    | "lease_recovered"
    | "dispatch_started"
    | "succeeded"
    | "retry_scheduled"
    | "needs_reconciliation"
    | "failed"
    | "exhausted"
    | "superseded"
    | "parked"
    | "released"
    | "operator_retry"
    | "operator_reconciled"
    | "provider_resumed";
  actorId: string | null;
  correlationId: string;
  code: string | null;
  /** Operator reason, trimmed. Never provider/guest text. */
  reason: string | null;
}

// ---------------------------------------------------------------------------
// Normalized envelopes
// ---------------------------------------------------------------------------

/**
 * Inbound event as stored in the inbox. The provider endpoint authenticates/verifies the
 * request per that provider's specification before building this. `propertyId` comes from
 * trusted integration configuration for `accountRef`, never from the payload.
 */
export interface InboundEventEnvelope {
  provider: ChannelProvider;
  accountRef: string;
  propertyId: string;
  kind: string;
  /** Provider event identifier, when the provider has one. */
  providerEventId?: string | null;
  /** Provider resource reference (e.g. reservation id) plus its version, when no event id. */
  providerReference?: string | null;
  providerVersion?: string | null;
  payloadVersion: number;
  payloadHash: string;
  payloadRef?: string | null;
  normalized: Readonly<Record<string, unknown>>;
  correlationId: string;
  causationId?: string | null;
  receivedAt: Date;
}

/**
 * Outbound delivery request. In the database implementation it is written by the same
 * transaction as the business change that creates the work (see `private.channel_enqueue` in
 * supabase/migrations/20261103100000_p13_channel_jobs.sql).
 */
export interface OutboundDeliveryEnvelope {
  provider: ChannelProvider;
  accountRef: string;
  propertyId: string;
  kind: string;
  /** Business idempotency key; also sent to the provider when it supports one. */
  idempotencyKey: string;
  payloadVersion: number;
  payloadHash: string;
  normalized: Readonly<Record<string, unknown>>;
  correlationId: string;
  causationId?: string | null;
  /** Required for full-state snapshot kinds (see `REVISIONED_KINDS`). */
  revision?: RevisionScope | null;
  retrySafety: RetrySafety;
  maxAttempts?: number;
}

/** Outbound kinds that publish full-state snapshots and therefore must carry a revision. */
export const REVISIONED_KINDS: ReadonlySet<string> = new Set([
  "inventory.publish",
  "rates.publish",
  "restrictions.publish",
]);

// ---------------------------------------------------------------------------
// Provider capability and outcomes
// ---------------------------------------------------------------------------

export interface ProviderCapabilities {
  /** Normalized outbound kinds the adapter can deliver. */
  outboundKinds: ReadonlySet<string>;
  /** Whether the provider honours our idempotency key on repeated deliveries. */
  idempotentDelivery: boolean;
}

/**
 * What a handler/adapter reports for one attempt. Codes are stable machine keys; the worker
 * attaches Spanish operator text and never stores provider/exception messages.
 */
export type HandlerOutcome =
  | { kind: "succeeded"; externalRef?: string | null }
  | { kind: "retryable"; code: string; retryAfterMs?: number }
  | { kind: "terminal"; code: string }
  | { kind: "unknown"; code: string }
  | { kind: "provider_unavailable"; code: ParkReason };

export interface HandlerContext {
  jobId: string;
  propertyId: string;
  correlationId: string;
  attempt: number;
  /**
   * Stable idempotency key, identical on every attempt and after restarts (it is the job's
   * dedupe key). Outbound adapters send it to the provider when supported. Inbound handlers
   * MUST pass it to an idempotent domain operation (e.g. a reservation/messaging `ingest` keyed
   * by it), because an inbound job can run again after a retry, timeout or crash.
   */
  idempotencyKey: string;
  /** Lease deadline; long operations must finish or extend before it. */
  leaseExpiresAt: Date;
}

/** Read-only view handed to handlers: no lease token, no repository access. */
export interface DispatchedJob {
  id: string;
  direction: JobDirection;
  propertyId: string;
  provider: ChannelProvider;
  accountRef: string;
  kind: string;
  payloadVersion: number;
  payloadHash: string;
  payloadRef: string | null;
  normalized: Readonly<Record<string, unknown>>;
  correlationId: string;
  causationId: string | null;
  revision: RevisionScope | null;
}

/**
 * Domain-side handler for one normalized inbound kind (supplied by later module tasks).
 * Contract: the worker may invoke it more than once for the same job (retry, handler timeout,
 * lease recovery after a crash). The handler must call a public domain operation that is
 * idempotent by `ctx.idempotencyKey`, so a repeat returns the original result instead of
 * creating a second reservation/message. It must not write tables directly.
 */
export type InboundHandler = (job: DispatchedJob, ctx: HandlerContext) => Promise<HandlerOutcome>;

/** Provider adapter for outbound deliveries (supplied by provider tasks P11/P12/P14/P15). */
export interface OutboundAdapter {
  readonly provider: ChannelProvider;
  readonly capabilities: ProviderCapabilities;
  deliver(job: DispatchedJob, ctx: HandlerContext): Promise<HandlerOutcome>;
}

/** Resolution of a provider/account at dispatch time. */
export type ProviderResolution =
  { status: "available"; adapter: OutboundAdapter } | { status: "unconfigured" };

export interface ProviderRegistry {
  resolve(provider: ChannelProvider, accountRef: string): ProviderResolution;
}
