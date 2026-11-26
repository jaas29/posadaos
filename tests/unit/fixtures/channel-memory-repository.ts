// UNIT EVIDENCE ONLY. In-memory fake of the channel job store used to exercise the public P13
// service/worker seam deterministically. It is not durable, not concurrency-safe across
// processes and never selectable by the application. Each method body is synchronous after
// entry, so concurrent calls inside one Node process interleave only between methods, which
// models the per-statement atomicity the proposed SQL functions must provide.
import type { OperationResult } from "@/contracts/result";
import {
  clampLeaseMs,
  jobError,
  OPERATOR_RETRYABLE,
  type ChannelJob,
  type ChannelJobRepository,
  type ClaimedJob,
  type JobEvent,
  type JobState,
  type LeaseTransition,
  type NewChannelJob,
} from "@/modules/channels";

const ok = <T>(data: T): OperationResult<T> => ({ status: "ok", data });
const notFound = (): OperationResult<never> => ({
  status: "not_found",
  code: "channel_job_not_found",
  message: "No se encontró el trabajo de canal.",
});
const clone = <T>(value: T): T => structuredClone(value);

export interface MemoryChannelRepository extends ChannelJobRepository {
  /** Test inspection helpers (not part of the port). */
  all(): ChannelJob[];
  events(): JobEvent[];
  watermark(scopeKey: string): number | undefined;
}

export function createMemoryChannelRepository(): MemoryChannelRepository {
  const jobs = new Map<string, ChannelJob>();
  const events: JobEvent[] = [];
  const watermarks = new Map<string, number>();
  let seq = 0;
  let tokenSeq = 0;

  function event(
    job: ChannelJob,
    type: JobEvent["type"],
    at: Date,
    extra: Partial<Pick<JobEvent, "actorId" | "code" | "reason">> = {},
  ) {
    events.push({
      jobId: job.id,
      propertyId: job.propertyId,
      at,
      type,
      actorId: extra.actorId ?? null,
      correlationId: job.correlationId,
      code: extra.code ?? null,
      reason: extra.reason ?? null,
    });
  }

  function clearLease(job: ChannelJob) {
    job.leaseOwner = null;
    job.leaseToken = null;
    job.leaseExpiresAt = null;
  }

  function scopeJobs(scopeKey: string) {
    return [...jobs.values()].filter((j) => j.revision?.scopeKey === scopeKey);
  }

  function supersede(job: ChannelJob, by: string, now: Date) {
    job.state = "superseded";
    job.supersededBy = by;
    job.parkReason = null;
    job.lastError = jobError("superseded");
    job.completedAt = now;
    job.updatedAt = now;
    clearLease(job);
    event(job, "superseded", now, { code: "superseded" });
  }

  /** Newest non-superseded job of the scope with a higher revision, if any. */
  function newerInScope(job: ChannelJob): ChannelJob | undefined {
    if (!job.revision) return undefined;
    const rev = job.revision.sourceRevision;
    return scopeJobs(job.revision.scopeKey)
      .filter(
        (j) => j.id !== job.id && j.state !== "superseded" && j.revision!.sourceRevision > rev,
      )
      .sort((a, b) => b.revision!.sourceRevision - a.revision!.sourceRevision)[0];
  }

  function markSucceeded(job: ChannelJob, now: Date, externalRef: string | null) {
    job.state = "succeeded";
    job.priorOutcomeUnknown = false;
    job.externalRef = externalRef;
    job.lastError = null;
    job.parkReason = null;
    job.completedAt = now;
    job.updatedAt = now;
    clearLease(job);
    let code: string | null = null;
    if (job.revision) {
      const { scopeKey, sourceRevision } = job.revision;
      const current = watermarks.get(scopeKey);
      if (current === undefined || sourceRevision > current)
        watermarks.set(scopeKey, sourceRevision);
      else code = "stale_result_ignored_for_watermark";
      for (const older of scopeJobs(scopeKey)) {
        const unresolved: JobState[] = [
          "pending",
          "parked",
          "failed",
          "exhausted",
          "needs_reconciliation",
        ];
        if (older.revision!.sourceRevision < sourceRevision && unresolved.includes(older.state)) {
          supersede(older, job.id, now);
        }
      }
    }
    event(job, "succeeded", now, { code });
  }

  const repo: MemoryChannelRepository = {
    mode: "unit_fake",

    async enqueue(input: NewChannelJob, now: Date) {
      const existing = [...jobs.values()].find(
        (j) => j.direction === input.direction && j.dedupeKey === input.dedupeKey,
      );
      if (existing) {
        if (existing.payloadHash === input.payloadHash) {
          event(existing, "replayed", now);
          return ok({ status: "replayed" as const, job: clone(existing) });
        }
        event(existing, "dedupe_conflict", now, { code: "idempotency_key_reused" });
        return ok({ status: "conflict" as const, existingJobId: existing.id });
      }
      const job: ChannelJob = {
        ...clone(input),
        availableAt: new Date(input.availableAt),
        id: `job-${++seq}`,
        state: "pending",
        parkReason: null,
        attempts: 0,
        claims: 0,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        dispatchStartedAt: null,
        priorOutcomeUnknown: false,
        lastError: null,
        externalRef: null,
        supersededBy: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
      jobs.set(job.id, job);
      event(job, "enqueued", now);
      if (job.revision) {
        const { scopeKey, sourceRevision } = job.revision;
        const newer = scopeJobs(scopeKey)
          .filter((j) => j.id !== job.id && j.state !== "superseded")
          .filter((j) => j.revision!.sourceRevision >= sourceRevision)
          .sort((a, b) => b.revision!.sourceRevision - a.revision!.sourceRevision)[0];
        const published = watermarks.get(scopeKey);
        if (newer) {
          supersede(job, newer.id, now);
          return ok({ status: "superseded" as const, job: clone(job), supersededBy: newer.id });
        }
        if (published !== undefined && published >= sourceRevision) {
          supersede(job, "published_watermark", now);
          return ok({
            status: "superseded" as const,
            job: clone(job),
            supersededBy: "published_watermark",
          });
        }
        for (const older of scopeJobs(scopeKey)) {
          if (older.id === job.id || older.revision!.sourceRevision >= sourceRevision) continue;
          const queued =
            ["pending", "parked", "failed", "exhausted"].includes(older.state) ||
            (older.state === "leased" && older.dispatchStartedAt === null);
          if (queued) supersede(older, job.id, now);
        }
      }
      return ok({ status: "inserted" as const, job: clone(job) });
    },

    async claim({ workerId, now, leaseMs, limit }) {
      const t = now.getTime();
      const activeScopes = new Set(
        [...jobs.values()]
          .filter((j) => j.state === "leased" && j.leaseExpiresAt!.getTime() > t && j.revision)
          .map((j) => j.revision!.scopeKey),
      );
      const ready = [...jobs.values()]
        .filter(
          (j) =>
            (j.state === "pending" && j.availableAt.getTime() <= t) ||
            (j.state === "leased" && j.leaseExpiresAt!.getTime() <= t),
        )
        .sort(
          (a, b) => a.availableAt.getTime() - b.availableAt.getTime() || a.id.localeCompare(b.id),
        );
      const out: ClaimedJob[] = [];
      for (const job of ready) {
        if (out.length >= limit) break;
        if (job.revision && activeScopes.has(job.revision.scopeKey)) continue;
        const recovered = job.state === "leased";
        const recoveredAfterDispatch = recovered && job.dispatchStartedAt !== null;
        job.state = "leased";
        job.leaseOwner = workerId;
        job.leaseToken = `lease-${++tokenSeq}`;
        job.leaseExpiresAt = new Date(t + clampLeaseMs(leaseMs));
        job.claims += 1;
        // A recovered lease that had started dispatch leaves an unknown external outcome.
        job.priorOutcomeUnknown = job.priorOutcomeUnknown || recoveredAfterDispatch;
        job.dispatchStartedAt = null;
        job.updatedAt = now;
        if (job.revision) activeScopes.add(job.revision.scopeKey);
        event(job, recovered ? "lease_recovered" : "claimed", now);
        out.push({
          job: clone(job),
          leaseToken: job.leaseToken,
          recovered,
          recoveredAfterDispatch,
        });
      }
      return ok(out);
    },

    async startDispatch(jobId, token, now) {
      const job = jobs.get(jobId);
      if (job?.state === "superseded" && job.supersededBy) {
        return ok({ status: "superseded" as const, supersededBy: job.supersededBy });
      }
      if (!job || job.state !== "leased" || job.leaseToken !== token) {
        return ok({ status: "lease_lost" as const });
      }
      if (job.leaseExpiresAt!.getTime() <= now.getTime())
        return ok({ status: "lease_lost" as const });
      const newer = newerInScope(job);
      const published = job.revision ? watermarks.get(job.revision.scopeKey) : undefined;
      if (newer || (published !== undefined && published >= job.revision!.sourceRevision)) {
        const by = newer?.id ?? "published_watermark";
        supersede(job, by, now);
        return ok({ status: "superseded" as const, supersededBy: by });
      }
      job.attempts += 1;
      job.dispatchStartedAt = now;
      job.updatedAt = now;
      event(job, "dispatch_started", now);
      return ok({ status: "started" as const, job: clone(job) });
    },

    async extendLease(jobId, token, now, leaseMs) {
      const job = jobs.get(jobId);
      if (
        !job ||
        job.state !== "leased" ||
        job.leaseToken !== token ||
        job.leaseExpiresAt! <= now
      ) {
        return ok({ extended: false, leaseExpiresAt: null });
      }
      job.leaseExpiresAt = new Date(now.getTime() + clampLeaseMs(leaseMs));
      return ok({ extended: true, leaseExpiresAt: job.leaseExpiresAt });
    },

    async finish(jobId, token, now, transition: LeaseTransition) {
      const job = jobs.get(jobId);
      if (!job || job.state !== "leased" || job.leaseToken !== token) {
        return ok({ status: "lease_lost" as const });
      }
      job.updatedAt = now;
      switch (transition.state) {
        case "succeeded":
          markSucceeded(job, now, transition.externalRef);
          break;
        case "pending":
          job.state = "pending";
          job.availableAt = transition.availableAt;
          job.lastError = transition.error;
          job.priorOutcomeUnknown = job.priorOutcomeUnknown || transition.outcomeUnknown;
          job.dispatchStartedAt = null;
          clearLease(job);
          event(job, "retry_scheduled", now, { code: transition.error.code });
          break;
        case "released":
          job.state = "pending";
          job.availableAt = now;
          job.dispatchStartedAt = null;
          clearLease(job);
          event(job, "released", now);
          break;
        case "superseded":
          supersede(job, transition.supersededBy, now);
          break;
        case "parked":
          job.state = "parked";
          job.parkReason = transition.parkReason;
          job.lastError = transition.error;
          clearLease(job);
          event(job, "parked", now, { code: transition.error.code });
          break;
        default:
          if (transition.state === "needs_reconciliation") job.priorOutcomeUnknown = true;
          job.state = transition.state;
          job.lastError = transition.error;
          clearLease(job);
          event(job, transition.state, now, { code: transition.error.code });
      }
      return ok({ status: "recorded" as const, job: clone(job) });
    },

    async get(propertyId, jobId) {
      const job = jobs.get(jobId);
      return job && job.propertyId === propertyId ? ok(clone(job)) : notFound();
    },

    async listByState(propertyId, states, limit) {
      return ok(
        [...jobs.values()]
          .filter((j) => j.propertyId === propertyId && states.includes(j.state))
          .slice(0, limit)
          .map(clone),
      );
    },

    async listEvents(propertyId, jobId) {
      return ok(events.filter((e) => e.jobId === jobId && e.propertyId === propertyId).map(clone));
    },

    async operatorRetry(propertyId, jobId, extraAttempts, action) {
      const job = jobs.get(jobId);
      if (!job || job.propertyId !== propertyId) return notFound();
      if (!OPERATOR_RETRYABLE.has(job.state)) {
        return { status: "validation", code: "job_not_retryable", message: "No reintentable." };
      }
      job.state = "pending";
      job.parkReason = null;
      job.maxAttempts = job.attempts + extraAttempts;
      job.claims = 0;
      job.dispatchStartedAt = null;
      job.availableAt = action.now;
      job.updatedAt = action.now;
      event(job, "operator_retry", action.now, { actorId: action.actorId, reason: action.reason });
      return ok(clone(job));
    },

    async reconcile(propertyId, jobId, resolution, action) {
      const job = jobs.get(jobId);
      if (!job || job.propertyId !== propertyId) return notFound();
      if (job.state !== "needs_reconciliation") {
        return { status: "validation", code: "job_not_reconcilable", message: "No conciliable." };
      }
      event(job, "operator_reconciled", action.now, {
        actorId: action.actorId,
        reason: action.reason,
        code: resolution,
      });
      if (resolution === "confirmed_delivered") markSucceeded(job, action.now, job.externalRef);
      else if (resolution === "confirmed_not_delivered") {
        job.state = "pending";
        job.maxAttempts = Math.max(job.maxAttempts, job.attempts + 1);
        job.claims = 0;
        job.dispatchStartedAt = null;
        job.priorOutcomeUnknown = false;
        job.availableAt = action.now;
      } else {
        job.state = "failed";
        job.lastError = {
          code: "reconciliation_abandoned",
          message: "Abandonado tras conciliación.",
        };
      }
      job.updatedAt = action.now;
      return ok(clone(job));
    },

    async resumeParked(propertyId, provider, accountRef, action) {
      let resumed = 0;
      for (const job of jobs.values()) {
        if (
          job.state === "parked" &&
          job.propertyId === propertyId &&
          job.provider === provider &&
          job.accountRef === accountRef
        ) {
          job.state = "pending";
          job.parkReason = null;
          job.dispatchStartedAt = null;
          job.availableAt = action.now;
          job.updatedAt = action.now;
          event(job, "provider_resumed", action.now, {
            actorId: action.actorId,
            reason: action.reason,
          });
          resumed += 1;
        }
      }
      return ok({ resumed });
    },

    all: () => [...jobs.values()].map(clone),
    events: () => events.map(clone),
    watermark: (scopeKey) => watermarks.get(scopeKey),
  };
  return repo;
}
