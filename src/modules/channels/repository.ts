// Durable job store port. Every method is one atomic unit in the real store.
// Implementations:
// - database: postgres-repository.ts over the canonical migration
//   supabase/migrations/20261103100000_p13_channel_jobs.sql (real-DB evidence:
//   tests/integration/channel-jobs.test.ts).
// - unavailable: no database connection is configured for the worker, so every call returns an
//   explicit pending outcome and the worker idles without claiming to process anything.
// - an in-memory fake exists only under tests/ as unit evidence of the decision logic.
import type { OperationResult } from "@/contracts/result";
import type { AttemptDecision } from "./policy";
import type { ChannelJob, JobEvent, JobState } from "./types";

export type ChannelRepositoryMode = "database" | "unavailable" | "unit_fake";

/** Fields supplied when a job is created; the store fills ids, timestamps and lease state. */
export type NewChannelJob = Omit<
  ChannelJob,
  | "id"
  | "state"
  | "parkReason"
  | "attempts"
  | "claims"
  | "leaseOwner"
  | "leaseToken"
  | "leaseExpiresAt"
  | "dispatchStartedAt"
  | "priorOutcomeUnknown"
  | "lastError"
  | "externalRef"
  | "supersededBy"
  | "createdAt"
  | "updatedAt"
  | "completedAt"
>;

export type EnqueueOutcome =
  /** New job stored. */
  | { status: "inserted"; job: ChannelJob }
  /** Same direction + dedupe key + payload hash: exact replay, nothing new stored. */
  | { status: "replayed"; job: ChannelJob }
  /** Same key, different payload hash: explicit conflict; recorded as an event. */
  | { status: "conflict"; existingJobId: string }
  /** Stored as `superseded` because the scope already has a newer source revision. */
  | { status: "superseded"; job: ChannelJob; supersededBy: string };

export interface ClaimedJob {
  job: ChannelJob;
  leaseToken: string;
  /** The job was leased by a worker whose lease expired (crash/restart recovery). */
  recovered: boolean;
  /** The expired lease had already started dispatch: the external outcome is unknown. */
  recoveredAfterDispatch: boolean;
}

export interface ClaimRequest {
  workerId: string;
  now: Date;
  leaseMs: number;
  limit: number;
}

export type StartDispatchOutcome =
  | { status: "started"; job: ChannelJob }
  | { status: "lease_lost" }
  | { status: "superseded"; supersededBy: string };

/** Final transition for a leased job. `released` returns it to pending without an attempt. */
export type LeaseTransition =
  AttemptDecision | { state: "released" } | { state: "superseded"; supersededBy: string };

export type FinishOutcome = { status: "recorded"; job: ChannelJob } | { status: "lease_lost" };

export type ReconcileResolution =
  /** Operator confirmed with the provider that the effect happened. */
  | "confirmed_delivered"
  /** Operator confirmed it did not happen; safe to dispatch again. */
  | "confirmed_not_delivered"
  /** Give up deliberately; stays visible as failed. */
  | "abandon";

export interface OperatorAction {
  actorId: string;
  reason: string;
  now: Date;
}

export interface ChannelJobRepository {
  readonly mode: ChannelRepositoryMode;
  /**
   * Insert-or-replay by (direction, dedupeKey). For a job with a revision scope it also
   * supersedes queued (not dispatched) older revisions of the scope, or stores the new job as
   * superseded when a newer revision already exists. Must run inside the caller's business
   * transaction for outbound work (SQL: `private.channel_enqueue`).
   */
  enqueue(job: NewChannelJob, now: Date): Promise<OperationResult<EnqueueOutcome>>;
  /**
   * Leases up to `limit` ready jobs: pending with `availableAt <= now`, or leased with an
   * expired lease. Never leases a job whose revision scope has another active lease. Each grant
   * gets a fresh token, so a previous holder can no longer record outcomes.
   */
  claim(request: ClaimRequest): Promise<OperationResult<ClaimedJob[]>>;
  /** Marks the external effect/handler as started and counts the attempt (token-checked). */
  startDispatch(
    jobId: string,
    leaseToken: string,
    now: Date,
  ): Promise<OperationResult<StartDispatchOutcome>>;
  extendLease(
    jobId: string,
    leaseToken: string,
    now: Date,
    leaseMs: number,
  ): Promise<OperationResult<{ extended: boolean; leaseExpiresAt: Date | null }>>;
  /**
   * Records the lease's final transition (token-checked). A success with a revision advances the
   * scope's published watermark monotonically and supersedes older unresolved jobs of the scope.
   */
  finish(
    jobId: string,
    leaseToken: string,
    now: Date,
    transition: LeaseTransition,
  ): Promise<OperationResult<FinishOutcome>>;
  get(propertyId: string, jobId: string): Promise<OperationResult<ChannelJob>>;
  listByState(
    propertyId: string,
    states: readonly JobState[],
    limit: number,
  ): Promise<OperationResult<ChannelJob[]>>;
  listEvents(propertyId: string, jobId: string): Promise<OperationResult<JobEvent[]>>;
  /** failed/exhausted/parked → pending with `extraAttempts` more budget. Audited. */
  operatorRetry(
    propertyId: string,
    jobId: string,
    extraAttempts: number,
    action: OperatorAction,
  ): Promise<OperationResult<ChannelJob>>;
  /** needs_reconciliation → succeeded / pending / failed per resolution. Audited. */
  reconcile(
    propertyId: string,
    jobId: string,
    resolution: ReconcileResolution,
    action: OperatorAction,
  ): Promise<OperationResult<ChannelJob>>;
  /** parked jobs of one provider/account → pending. Audited. Returns the count resumed. */
  resumeParked(
    propertyId: string,
    provider: string,
    accountRef: string,
    action: OperatorAction,
  ): Promise<OperationResult<{ resumed: number }>>;
}

export const CHANNEL_SCHEMA_PENDING_MESSAGE =
  "La cola de canales no está disponible porque el trabajador no tiene una conexión a la base de datos configurada. No se recibió, envió ni procesó nada.";

/** Explicit pending store used when the worker has no database connection configured. */
export function createUnavailableChannelRepository(): ChannelJobRepository {
  const pending = async () =>
    ({
      status: "provider_pending",
      code: "channel_store_unconfigured",
      message: CHANNEL_SCHEMA_PENDING_MESSAGE,
    }) as const;
  return {
    mode: "unavailable",
    enqueue: pending,
    claim: pending,
    startDispatch: pending,
    extendLease: pending,
    finish: pending,
    get: pending,
    listByState: pending,
    listEvents: pending,
    operatorRetry: pending,
    reconcile: pending,
    resumeParked: pending,
  };
}
