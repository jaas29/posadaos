// Channel worker orchestration (P13): claims durable jobs, dispatches them only through
// injected domain handlers (inbound) or provider adapters (outbound), and records the outcome.
// Restart safety comes from the store: expired leases are reclaimed, and a lease that had
// already started a non-idempotent external effect becomes `needs_reconciliation`, never a
// silent resend.
import {
  DEFAULT_LEASE_MS,
  DEFAULT_RETRY_POLICY,
  clampLeaseMs,
  decideAfterAttempt,
  describeJobForLog,
  jobError,
  systemClock,
  type ChannelJob,
  type ChannelJobRepository,
  type ClaimedJob,
  type Clock,
  type DispatchedJob,
  type HandlerContext,
  type HandlerOutcome,
  type InboundHandler,
  type LeaseTransition,
  type ProviderRegistry,
  type RetryPolicy,
} from "@/modules/channels";

export interface WorkerLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface ChannelWorkerDeps {
  workerId: string;
  repository: ChannelJobRepository;
  /** Outbound adapters by provider/account; unknown pairs park jobs as unconfigured. */
  providers: ProviderRegistry;
  /** Inbound domain handlers by normalized kind; missing kinds park jobs. */
  inboundHandlers: Readonly<Record<string, InboundHandler>>;
  clock?: Clock;
  policy?: RetryPolicy;
  leaseMs?: number;
  batchSize?: number;
  /** Absolute provider deadline for a time-limited runtime. Job leases still expire normally. */
  deliveryDeadline?: Date;
  random?: () => number;
  logger?: WorkerLogger;
}

export type JobResult =
  | "succeeded"
  | "retry_scheduled"
  | "needs_reconciliation"
  | "failed"
  | "exhausted"
  | "parked"
  | "superseded"
  | "lease_lost";

export type RunSummary =
  | { status: "ok"; claimed: number; results: { jobId: string; result: JobResult }[] }
  | { status: "store_unavailable"; code: string; message: string };

const silentLogger: WorkerLogger = { info: () => {}, warn: () => {} };

function view(job: ChannelJob): DispatchedJob {
  return {
    id: job.id,
    direction: job.direction,
    propertyId: job.propertyId,
    provider: job.provider,
    accountRef: job.accountRef,
    kind: job.kind,
    payloadVersion: job.payloadVersion,
    payloadHash: job.payloadHash,
    payloadRef: job.payloadRef,
    normalized: job.normalized,
    correlationId: job.correlationId,
    causationId: job.causationId,
    revision: job.revision,
  };
}

function resultOf(transition: LeaseTransition): JobResult {
  switch (transition.state) {
    case "pending":
      return "retry_scheduled";
    case "released":
      return "lease_lost";
    default:
      return transition.state;
  }
}

class HandlerTimeout extends Error {}

export function createChannelWorker(deps: ChannelWorkerDeps) {
  const clock = deps.clock ?? systemClock;
  const policy = deps.policy ?? DEFAULT_RETRY_POLICY;
  const leaseMs = clampLeaseMs(deps.leaseMs ?? DEFAULT_LEASE_MS);
  const batchSize = Math.max(1, Math.min(deps.batchSize ?? 10, 100));
  const random = deps.random ?? Math.random;
  const log = deps.logger ?? silentLogger;
  const repo = deps.repository;

  async function finish(
    job: ChannelJob,
    token: string,
    transition: LeaseTransition,
  ): Promise<JobResult> {
    const recorded = await repo.finish(job.id, token, clock.now(), transition);
    if (recorded.status !== "ok") {
      // The lease will expire and the job is recovered by the store; nothing is assumed.
      log.warn(`no se pudo registrar el resultado (${recorded.code}); ${describeJobForLog(job)}`);
      return "lease_lost";
    }
    if (recorded.data.status === "lease_lost") {
      log.warn(`arrendamiento perdido antes de registrar; ${describeJobForLog(job)}`);
      return "lease_lost";
    }
    log.info(describeJobForLog(recorded.data.job));
    return resultOf(transition);
  }

  async function invoke(
    call: () => Promise<HandlerOutcome>,
    direction: ChannelJob["direction"],
    deadlineMs: number,
  ): Promise<HandlerOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        call(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new HandlerTimeout()), Math.max(0, deadlineMs));
        }),
      ]);
    } catch (error) {
      const code = error instanceof HandlerTimeout ? "handler_timeout" : "handler_exception";
      // Exception text may contain payload data: only the stable code is kept. An outbound
      // adapter that threw or timed out may already have reached the provider.
      return direction === "inbound" ? { kind: "retryable", code } : { kind: "unknown", code };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function processOne(claimed: ClaimedJob): Promise<JobResult> {
    const { job, leaseToken: token } = claimed;
    // The external outcome of an earlier attempt is unknown: either this lease recovered one
    // that had started dispatch, or a previous attempt ended unknown and was retried.
    const unknownPrior = claimed.recoveredAfterDispatch || job.priorOutcomeUnknown;
    const reconcileUnknown = () =>
      finish(job, token, {
        state: "needs_reconciliation",
        error: claimed.recoveredAfterDispatch
          ? jobError("lease_expired_after_dispatch")
          : jobError("prior_outcome_unknown_unsafe_adapter"),
      });

    if (unknownPrior && job.direction === "outbound" && job.retrySafety !== "provider_idempotent") {
      return reconcileUnknown();
    }
    if (job.claims > policy.maxClaims) {
      return unknownPrior && job.direction === "outbound"
        ? reconcileUnknown()
        : finish(job, token, { state: "exhausted", error: jobError("lease_recovery_limit") });
    }
    if (job.attempts >= job.maxAttempts) {
      const error = job.lastError ?? jobError("retry_budget_used");
      return unknownPrior && job.direction === "outbound"
        ? finish(job, token, { state: "needs_reconciliation", error })
        : finish(job, token, { state: "exhausted", error });
    }

    // Resolve the target before any attempt is counted. Missing config parks the job, except
    // when an earlier outcome is unknown: then only reconciliation is safe.
    let call: (ctx: HandlerContext) => Promise<HandlerOutcome>;
    let effective = job;
    if (job.direction === "inbound") {
      // Inbound repeats are safe by contract: handlers use ctx.idempotencyKey with an
      // idempotent domain operation (see InboundHandler).
      const handler = deps.inboundHandlers[job.kind];
      if (!handler) {
        return finish(job, token, {
          state: "parked",
          parkReason: "handler_missing",
          error: jobError("handler_missing"),
        });
      }
      call = (ctx) => handler(view(job), ctx);
    } else {
      const resolved = deps.providers.resolve(job.provider, job.accountRef);
      const adapter = resolved.status === "available" ? resolved.adapter : null;
      const supported = adapter?.capabilities.outboundKinds.has(job.kind) ?? false;
      if (unknownPrior && !(adapter && supported && adapter.capabilities.idempotentDelivery)) {
        // Repeating is allowed only through the CURRENT adapter's idempotent delivery.
        return reconcileUnknown();
      }
      if (!adapter) {
        return finish(job, token, {
          state: "parked",
          parkReason: "provider_unconfigured",
          error: jobError("provider_unconfigured"),
        });
      }
      if (!supported) {
        return finish(job, token, {
          state: "parked",
          parkReason: "capability_unsupported",
          error: jobError("capability_unsupported"),
        });
      }
      // A later unknown outcome may be retried only when both the job and the current adapter
      // declare provider-side idempotency.
      if (job.retrySafety === "provider_idempotent" && !adapter.capabilities.idempotentDelivery) {
        effective = { ...job, retrySafety: "reconcile_first" };
      }
      call = (ctx) => adapter.deliver(view(job), ctx);
    }

    if (deps.deliveryDeadline && clock.now() >= deps.deliveryDeadline) return "lease_lost";

    const started = await repo.startDispatch(job.id, token, clock.now());
    if (started.status !== "ok") {
      log.warn(`no se pudo iniciar el envío (${started.code}); ${describeJobForLog(job)}`);
      return "lease_lost";
    }
    if (started.data.status === "lease_lost") return "lease_lost";
    if (started.data.status === "superseded") {
      log.info(
        `revisión reemplazada antes del envío; job=${job.id} por=${started.data.supersededBy}`,
      );
      return "superseded";
    }
    const current = started.data.job;
    const leaseExpiresAt = current.leaseExpiresAt ?? new Date(clock.now().getTime() + leaseMs);
    const ctx: HandlerContext = {
      jobId: current.id,
      propertyId: current.propertyId,
      correlationId: current.correlationId,
      attempt: current.attempts,
      idempotencyKey: current.dedupeKey,
      leaseExpiresAt: new Date(
        Math.min(leaseExpiresAt.getTime(), deps.deliveryDeadline?.getTime() ?? Infinity),
      ),
    };
    // Finish comfortably before the lease ends so the outcome is recorded under this lease.
    const deadline =
      ctx.leaseExpiresAt.getTime() - clock.now().getTime() - Math.min(5_000, leaseMs / 10);
    const outcome: HandlerOutcome =
      deadline > 0
        ? await invoke(() => call(ctx), current.direction, deadline)
        : { kind: "retryable", code: "worker_budget_expired" };
    const decision = decideAfterAttempt(
      { ...current, retrySafety: effective.retrySafety },
      outcome,
      clock.now(),
      policy,
      random,
    );
    return finish(current, token, decision);
  }

  /** Claims one batch and processes it. Safe to run from several workers at once. */
  async function runOnce(): Promise<RunSummary> {
    const claimed = await repo.claim({
      workerId: deps.workerId,
      now: clock.now(),
      leaseMs,
      limit: batchSize,
    });
    if (claimed.status !== "ok") {
      return { status: "store_unavailable", code: claimed.code, message: claimed.message };
    }
    const results = await Promise.all(
      claimed.data.map(async (c) => ({ jobId: c.job.id, result: await processOne(c) })),
    );
    return { status: "ok", claimed: claimed.data.length, results };
  }

  let running = false;
  let loop: Promise<void> | null = null;
  let wake: (() => void) | null = null;

  /** Polling loop. `stop` waits for the in-flight batch; leases cover anything interrupted. */
  function start(pollMs = 2_000, onSummary?: (summary: RunSummary) => void) {
    if (running) return;
    running = true;
    loop = (async () => {
      while (running) {
        const summary = await runOnce().catch((): RunSummary => ({
          status: "store_unavailable",
          code: "worker_iteration_failed",
          message: "La iteración del trabajador falló; se reintentará.",
        }));
        onSummary?.(summary);
        if (!running) break;
        const busy = summary.status === "ok" && summary.claimed === batchSize;
        if (!busy) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, pollMs);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          wake = null;
        }
      }
    })();
  }

  async function stop() {
    running = false;
    wake?.();
    await loop;
    loop = null;
  }

  return { runOnce, start, stop, leaseMs };
}

export type ChannelWorker = ReturnType<typeof createChannelWorker>;
