// Durable Postgres implementation of the channel job store port, over the canonical migration
// supabase/migrations/20261103100000_p13_channel_jobs.sql. Every port method is one SQL
// function call (one atomic unit). The database clock is authoritative for leases and
// readiness; the `now` arguments of the port are only used where the caller supplies a
// timestamp (retry `availableAt`, inbound `availableAt`).
//
// The store talks to Postgres through an injected executor (structurally compatible with a
// `pg` Pool) instead of PostgREST, because `private.channel_enqueue` must run inside the
// caller's business transaction and is deliberately not exposed over HTTP. The worker is
// trusted integration infrastructure: its connection must run as a role that may execute the
// worker functions (the database owner locally; service_role in a hosted deployment).
// Operator methods drop to the `authenticated` role with the actor's id for the duration of
// one transaction, so the SQL permission (`integrations.manage`) and audit checks still apply
// to that person. Web pages should prefer the user-scoped Supabase client for those RPCs.
import type { OperationResult } from "@/contracts/result";
import type {
  ChannelJobRepository,
  ClaimedJob,
  EnqueueOutcome,
  LeaseTransition,
  NewChannelJob,
  OperatorAction,
  ReconcileResolution,
} from "./repository";
import type { ChannelJob, JobEvent, JobState, ParkReason, RetrySafety } from "./types";

/** Minimal query surface (a `pg` Pool or PoolClient satisfies it). */
export interface SqlQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface SqlTransactionClient extends SqlQueryable {
  release(error?: Error | boolean): void;
}

export interface SqlPool extends SqlQueryable {
  connect(): Promise<SqlTransactionClient>;
}

type Row = Record<string, unknown>;

const DB_ERROR_MESSAGE =
  "La base de datos de la cola de canales no respondió; no se asumió ningún resultado y se reintentará.";

function date(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function maybeDate(value: unknown): Date | null {
  return value === null || value === undefined ? null : date(value);
}

function text(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

/** Maps a `channel_jobs` row (direct select or `to_jsonb`) to the port type. */
export function mapJobRow(row: Row): ChannelJob {
  const scopeKey = text(row.scope_key);
  const code = text(row.last_error_code);
  return {
    id: String(row.id),
    direction: row.direction as ChannelJob["direction"],
    propertyId: String(row.property_id),
    provider: String(row.provider),
    accountRef: String(row.account_ref),
    kind: String(row.kind),
    dedupeKey: String(row.dedupe_key),
    payloadVersion: Number(row.payload_version),
    payloadHash: String(row.payload_hash),
    payloadRef: text(row.payload_ref),
    normalized: (row.normalized ?? {}) as Record<string, unknown>,
    correlationId: String(row.correlation_id),
    causationId: text(row.causation_id),
    revision: scopeKey === null ? null : { scopeKey, sourceRevision: Number(row.source_revision) },
    retrySafety: row.retry_safety as RetrySafety,
    state: row.state as JobState,
    parkReason: (row.park_reason ?? null) as ParkReason | null,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    claims: Number(row.claims),
    availableAt: date(row.available_at),
    leaseOwner: text(row.lease_owner),
    leaseToken: text(row.lease_token),
    leaseExpiresAt: maybeDate(row.lease_expires_at),
    dispatchStartedAt: maybeDate(row.dispatch_started_at),
    priorOutcomeUnknown: row.prior_outcome_unknown === true,
    lastError: code === null ? null : { code, message: text(row.last_error_message) ?? "" },
    externalRef: text(row.external_ref),
    supersededBy: text(row.superseded_by),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    completedAt: maybeDate(row.completed_at),
  };
}

function mapEventRow(row: Row): JobEvent {
  return {
    jobId: String(row.job_id),
    propertyId: String(row.property_id),
    at: date(row.occurred_at),
    type: row.type as JobEvent["type"],
    actorId: text(row.actor_id),
    correlationId: String(row.correlation_id),
    code: text(row.code),
    reason: text(row.reason),
  };
}

const VALIDATION_TEXT: Record<string, string> = {
  reason_required: "Indique un motivo (entre 3 y 500 caracteres).",
  reconciliation_required:
    "Este trabajo tiene un resultado externo desconocido; concílielo antes de reintentar.",
  job_not_retryable: "Este trabajo no se puede reintentar en su estado actual.",
  job_not_reconcilable: "Este trabajo no está pendiente de conciliación.",
  resolution_invalid: "Resolución de conciliación no válida.",
  transition_invalid: "Transición de trabajo no válida.",
  channel_job_immutable: "Los identificadores de un trabajo de canal no se pueden modificar.",
};

/** Maps the P01/P02 SQL error contract (PT403/PT404/PT422) and connection failures. */
function failure(error: unknown, correlationId = "channel-store"): OperationResult<never> {
  const e = error as { code?: string; message?: string; detail?: string };
  if (e?.code === "PT403") {
    return {
      status: "denied",
      code: "permission_denied",
      message: "No tiene permiso para gestionar los trabajos de canales de esta propiedad.",
    };
  }
  if (e?.code === "PT404") {
    return {
      status: "not_found",
      code: "channel_job_not_found",
      message: "No se encontró el trabajo de canal.",
    };
  }
  if (e?.code === "PT422") {
    const code = e.detail ?? "validation_failed";
    return {
      status: "validation",
      code,
      message: VALIDATION_TEXT[code] ?? "Los datos del trabajo de canal no son válidos.",
    };
  }
  // Database text can echo values; only a stable code leaves this module.
  return {
    status: "retryable_failure",
    code: "channel_store_unavailable",
    message: DB_ERROR_MESSAGE,
    correlationId,
  };
}

function ok<T>(data: T): OperationResult<T> {
  return { status: "ok", data };
}

function transitionJson(now: Date, t: LeaseTransition): Record<string, unknown> {
  switch (t.state) {
    case "succeeded":
      return { state: t.state, external_ref: t.externalRef };
    case "pending":
      return {
        state: t.state,
        available_at: t.availableAt.toISOString(),
        error_code: t.error.code,
        error_message: t.error.message,
        outcome_unknown: t.outcomeUnknown,
      };
    case "released":
      return { state: t.state, available_at: now.toISOString() };
    case "superseded":
      return { state: t.state, superseded_by: t.supersededBy };
    case "parked":
      return {
        state: t.state,
        park_reason: t.parkReason,
        error_code: t.error.code,
        error_message: t.error.message,
      };
    default:
      return { state: t.state, error_code: t.error.code, error_message: t.error.message };
  }
}

export function enqueueJson(job: NewChannelJob): Record<string, unknown> {
  return {
    property_id: job.propertyId,
    direction: job.direction,
    provider: job.provider,
    account_ref: job.accountRef,
    kind: job.kind,
    dedupe_key: job.dedupeKey,
    payload_version: job.payloadVersion,
    payload_hash: job.payloadHash,
    payload_ref: job.payloadRef,
    normalized: job.normalized,
    correlation_id: job.correlationId,
    causation_id: job.causationId,
    scope_key: job.revision?.scopeKey ?? null,
    source_revision: job.revision?.sourceRevision ?? null,
    retry_safety: job.retrySafety,
    max_attempts: job.maxAttempts,
    available_at: job.availableAt.toISOString(),
  };
}

export function createPostgresChannelRepository(pool: SqlPool): ChannelJobRepository {
  async function one(sql: string, values: unknown[]): Promise<Row> {
    const { rows } = await pool.query(sql, values);
    return (rows[0] ?? {}) as Row;
  }

  /** One transaction as `authenticated` with the actor's id (SQL rechecks permissions). */
  async function asActor<T>(actorId: string, run: (db: SqlQueryable) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        "select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)",
        [JSON.stringify({ sub: actorId, role: "authenticated" })],
      );
      const result = await run(client);
      await client.query("commit");
      client.release();
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      client.release();
      throw error;
    }
  }

  const repo: ChannelJobRepository = {
    mode: "database",

    async enqueue(job) {
      try {
        const row = await one("select private.channel_enqueue($1::jsonb) as r", [
          JSON.stringify(enqueueJson(job)),
        ]);
        const r = row.r as Row;
        let outcome: EnqueueOutcome;
        switch (r.status) {
          case "conflict":
            outcome = { status: "conflict", existingJobId: String(r.job_id) };
            break;
          case "superseded":
            outcome = {
              status: "superseded",
              job: mapJobRow(r.job as Row),
              supersededBy: String(r.superseded_by),
            };
            break;
          default:
            outcome = {
              status: r.status as "inserted" | "replayed",
              job: mapJobRow(r.job as Row),
            };
        }
        return ok(outcome);
      } catch (error) {
        return failure(error, job.correlationId);
      }
    },

    async claim({ workerId, leaseMs, limit }) {
      try {
        const { rows } = await pool.query("select c from public.channel_claim($1, $2, $3) as c", [
          workerId,
          Math.round(leaseMs),
          limit,
        ]);
        return ok(
          (rows as Row[]).map((row): ClaimedJob => {
            const c = row.c as Row;
            return {
              job: mapJobRow(c.job as Row),
              leaseToken: String(c.lease_token),
              recovered: c.recovered === true,
              recoveredAfterDispatch: c.recovered_after_dispatch === true,
            };
          }),
        );
      } catch (error) {
        return failure(error);
      }
    },

    async startDispatch(jobId, leaseToken) {
      try {
        const r = (
          await one("select public.channel_start_dispatch($1, $2) as r", [jobId, leaseToken])
        ).r as Row;
        if (r.status === "started") return ok({ status: "started", job: mapJobRow(r.job as Row) });
        if (r.status === "superseded") {
          return ok({ status: "superseded", supersededBy: String(r.superseded_by) });
        }
        return ok({ status: "lease_lost" });
      } catch (error) {
        return failure(error);
      }
    },

    async extendLease(jobId, leaseToken, _now, leaseMs) {
      try {
        const row = await one("select public.channel_extend_lease($1, $2, $3) as r", [
          jobId,
          leaseToken,
          Math.round(leaseMs),
        ]);
        const expires = maybeDate(row.r);
        return ok({ extended: expires !== null, leaseExpiresAt: expires });
      } catch (error) {
        return failure(error);
      }
    },

    async finish(jobId, leaseToken, now, transition) {
      try {
        const r = (
          await one("select public.channel_finish($1, $2, $3::jsonb) as r", [
            jobId,
            leaseToken,
            JSON.stringify(transitionJson(now, transition)),
          ])
        ).r as Row;
        if (r.status !== "recorded") return ok({ status: "lease_lost" });
        return ok({ status: "recorded", job: mapJobRow(r.job as Row) });
      } catch (error) {
        return failure(error);
      }
    },

    async get(propertyId, jobId) {
      try {
        const { rows } = await pool.query(
          "select * from public.channel_jobs where id = $1 and property_id = $2",
          [jobId, propertyId],
        );
        const row = rows[0] as Row | undefined;
        return row
          ? ok(mapJobRow(row))
          : {
              status: "not_found",
              code: "channel_job_not_found",
              message: "No se encontró el trabajo de canal.",
            };
      } catch (error) {
        return failure(error);
      }
    },

    async listByState(propertyId, states, limit) {
      try {
        const { rows } = await pool.query(
          `select * from public.channel_jobs where property_id = $1 and state = any($2::text[])
           order by updated_at desc, id limit $3`,
          [propertyId, [...states], Math.max(1, Math.min(limit, 500))],
        );
        return ok((rows as Row[]).map(mapJobRow));
      } catch (error) {
        return failure(error);
      }
    },

    async listEvents(propertyId, jobId) {
      try {
        const { rows } = await pool.query(
          `select * from public.channel_job_events where property_id = $1 and job_id = $2
           order by occurred_at, id`,
          [propertyId, jobId],
        );
        return ok((rows as Row[]).map(mapEventRow));
      } catch (error) {
        return failure(error);
      }
    },

    async operatorRetry(propertyId, jobId, extraAttempts, action: OperatorAction) {
      try {
        const r = await asActor(action.actorId, async (db) => {
          const { rows } = await db.query(
            "select public.channel_operator_retry($1, $2, $3, $4) as r",
            [propertyId, jobId, extraAttempts, action.reason],
          );
          return (rows[0] as Row).r as Row;
        });
        return repo.get(propertyId, String(r.id));
      } catch (error) {
        return failure(error);
      }
    },

    async reconcile(propertyId, jobId, resolution: ReconcileResolution, action) {
      try {
        const r = await asActor(action.actorId, async (db) => {
          const { rows } = await db.query("select public.channel_reconcile($1, $2, $3, $4) as r", [
            propertyId,
            jobId,
            resolution,
            action.reason,
          ]);
          return (rows[0] as Row).r as Row;
        });
        return repo.get(propertyId, String(r.id));
      } catch (error) {
        return failure(error);
      }
    },

    async resumeParked(propertyId, provider, accountRef, action) {
      try {
        const resumed = await asActor(action.actorId, async (db) => {
          const { rows } = await db.query(
            "select public.channel_resume_parked($1, $2, $3, $4) as r",
            [propertyId, provider, accountRef, action.reason],
          );
          return Number((rows[0] as Row).r);
        });
        return ok({ resumed });
      } catch (error) {
        return failure(error);
      }
    },
  };
  return repo;
}
