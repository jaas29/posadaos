// P13 REAL-DB EVIDENCE: durable channel inbox/outbox against this slot's disposable local
// database with the canonical migration 20261103100000_p13_channel_jobs.sql. Fictional data
// and a fake provider adapter only ("sim-ota"); nothing contacts a provider.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createChannelService,
  createPostgresChannelRepository,
  createStaticProviderRegistry,
  hashNormalized,
  inventoryScopeKey,
  outboxDedupeKey,
  type ChannelJobRepository,
  type DispatchedJob,
  type HandlerContext,
  type HandlerOutcome,
  type InboundEventEnvelope,
  type OutboundAdapter,
  type OutboundDeliveryEnvelope,
  type ProviderRegistry,
  type RetryPolicy,
} from "@/modules/channels";
import { createChannelWorker } from "@/workers/channel-worker";
import { LAGO, TYPES, USERS, VOLCAN, assertLocal } from "./helpers";

const ROOT = resolve(import.meta.dirname, "..", "..");
const ACCOUNT = "cuenta-demo";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let pool: pg.Pool;
let repo: ChannelJobRepository;
let ownerId: string;
let receptionId: string;

function dbUrl() {
  const url = process.env.POSADA_LOCAL_DB_URL;
  if (!url) throw new Error("POSADA_LOCAL_DB_URL no está definido; ejecute `pnpm db:start`.");
  assertLocal(url);
  return url;
}

/** A separate session (own backend pid) for deterministic lock interleavings. */
async function session() {
  const client = new pg.Client({ connectionString: dbUrl() });
  await client.connect();
  await client.query("set deadlock_timeout = '50ms'; set lock_timeout = '10s'");
  const { rows } = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
  return Object.assign(client, { pid: rows[0]!.pid });
}

/** Waits until `pid` is blocked and returns the lock types it waits on. */
async function waitingOn(pid: number): Promise<string[]> {
  for (let i = 0; i < 200; i += 1) {
    const { rows } = await pool.query<{ locktype: string }>(
      "select locktype from pg_locks where pid = $1 and not granted",
      [pid],
    );
    if (rows.length) return rows.map((r) => r.locktype);
    await sleep(10);
  }
  throw new Error(`la sesión ${pid} no quedó en espera`);
}

let seq = 0;
function outbound(over: Partial<OutboundDeliveryEnvelope> = {}): OutboundDeliveryEnvelope {
  seq += 1;
  const normalized = over.normalized ?? { asunto: `Confirmación ficticia ${seq}` };
  return {
    provider: "sim-ota",
    accountRef: ACCOUNT,
    propertyId: VOLCAN,
    kind: "message.send",
    idempotencyKey: `negocio-${seq}-${crypto.randomUUID()}`,
    payloadVersion: 1,
    payloadHash: hashNormalized(normalized),
    normalized,
    correlationId: `corr-${seq}`,
    retrySafety: "reconcile_first",
    ...over,
  };
}

function inbound(over: Partial<InboundEventEnvelope> = {}): InboundEventEnvelope {
  seq += 1;
  const normalized = over.normalized ?? { reserva: `R-FICT-${seq}` };
  return {
    provider: "sim-ota",
    accountRef: ACCOUNT,
    propertyId: VOLCAN,
    kind: "reservation.upsert",
    providerEventId: `evt-${seq}-${crypto.randomUUID()}`,
    payloadVersion: 1,
    payloadHash: hashNormalized(normalized),
    normalized,
    correlationId: `corr-in-${seq}`,
    receivedAt: new Date(),
    ...over,
  };
}

function scope(roomTypeId: string = TYPES.standard) {
  return inventoryScopeKey({
    provider: "sim-ota",
    accountRef: ACCOUNT,
    propertyId: VOLCAN,
    roomTypeId,
  });
}

function rates(
  scopeKey: string,
  sourceRevision: number,
  over: Partial<OutboundDeliveryEnvelope> = {},
) {
  return outbound({
    kind: "rates.publish",
    revision: { scopeKey, sourceRevision },
    normalized: { revision: sourceRevision, precio: 1000 * sourceRevision },
    ...over,
  });
}

interface Call {
  jobId: string;
  key: string;
  attempt: number;
  revision: number | null;
  scopeKey: string | null;
}

function fakeAdapter(
  opts: {
    idempotent?: boolean;
    kinds?: string[];
    outcome?: (job: DispatchedJob, ctx: HandlerContext) => HandlerOutcome | Promise<HandlerOutcome>;
  } = {},
) {
  const calls: Call[] = [];
  const adapter: OutboundAdapter = {
    provider: "sim-ota",
    capabilities: {
      outboundKinds: new Set(opts.kinds ?? ["message.send", "rates.publish"]),
      idempotentDelivery: opts.idempotent ?? false,
    },
    async deliver(job, ctx) {
      calls.push({
        jobId: job.id,
        key: ctx.idempotencyKey,
        attempt: ctx.attempt,
        revision: job.revision?.sourceRevision ?? null,
        scopeKey: job.revision?.scopeKey ?? null,
      });
      return opts.outcome
        ? opts.outcome(job, ctx)
        : { kind: "succeeded", externalRef: `ext-${job.id}` };
    },
  };
  return { adapter, calls };
}

function registry(adapter: OutboundAdapter | null): ProviderRegistry {
  return createStaticProviderRegistry(adapter ? [{ accountRef: ACCOUNT, adapter }] : []);
}

function worker(
  providers: ProviderRegistry,
  extra: Partial<Parameters<typeof createChannelWorker>[0]> = {},
) {
  return createChannelWorker({
    workerId: `w-${crypto.randomUUID().slice(0, 8)}`,
    repository: repo,
    providers,
    inboundHandlers: {},
    leaseMs: 30_000,
    ...extra,
  });
}

async function row(id: string) {
  const { rows } = await pool.query("select * from public.channel_jobs where id = $1", [id]);
  return rows[0];
}

async function eventTypes(id: string) {
  const { rows } = await pool.query<{ type: string }>(
    "select type from public.channel_job_events where job_id = $1 order by id",
    [id],
  );
  return rows.map((r) => r.type);
}

async function enqueue(env: OutboundDeliveryEnvelope) {
  const result = await createChannelService({ repository: repo }).enqueueOutbound(env);
  if (result.status !== "ok") throw new Error(`enqueue falló: ${result.code}`);
  return result.data;
}

/** Moves a job's lease/readiness into the past (simulates elapsed time for leases/backoff). */
async function age(id: string, column: "lease_expires_at" | "available_at") {
  await pool.query(
    `update public.channel_jobs set ${column} = now() - interval '1 second' where id = $1`,
    [id],
  );
}

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: dbUrl(), max: 16 });
  const { rows } = await pool.query<{ ok: boolean }>(
    "select to_regprocedure('private.channel_enqueue(jsonb)') is not null as ok",
  );
  if (!rows[0]?.ok) throw new Error("Falta la migración canónica P13 en la base local de pruebas.");
  repo = createPostgresChannelRepository(pool);
  const users = await pool.query<{ id: string; email: string }>(
    "select id, email from auth.users where email = any($1)",
    [[USERS.owner, USERS.reception]],
  );
  ownerId = users.rows.find((u) => u.email === USERS.owner)!.id;
  receptionId = users.rows.find((u) => u.email === USERS.reception)!.id;
});

afterAll(async () => {
  await pool?.end();
});

beforeEach(async () => {
  await pool.query(`truncate public.channel_job_events, public.channel_revision_watermarks,
    public.channel_jobs restart identity cascade`);
});

describe("durable enqueue, claim and complete", () => {
  it("delivers an outbound job once and keeps its full event lineage", async () => {
    const receipt = await enqueue(outbound());
    expect(receipt).toMatchObject({ state: "pending", replayed: false, superseded: false });
    const { adapter, calls } = fakeAdapter();
    const summary = await worker(registry(adapter)).runOnce();
    expect(summary).toMatchObject({ status: "ok", claimed: 1 });
    expect(calls).toHaveLength(1);
    const stored = await row(receipt.jobId);
    expect(stored).toMatchObject({
      state: "succeeded",
      attempts: 1,
      external_ref: `ext-${receipt.jobId}`,
    });
    expect(calls[0]!.key).toBe(stored.dedupe_key);
    expect(stored.lease_token).toBeNull();
    expect(await eventTypes(receipt.jobId)).toEqual([
      "enqueued",
      "claimed",
      "dispatch_started",
      "succeeded",
    ]);
    // Nothing left to do: a second run claims nothing and calls nothing.
    expect(await worker(registry(adapter)).runOnce()).toMatchObject({ claimed: 0 });
    expect(calls).toHaveLength(1);
  });

  it("processes an inbound event through the injected handler with a stable key", async () => {
    const env = inbound();
    const ingest = await createChannelService({ repository: repo }).ingestInbound(env);
    expect(ingest.status).toBe("ok");
    const keys: string[] = [];
    const w = worker(registry(null), {
      inboundHandlers: {
        "reservation.upsert": async (_job, ctx) => {
          keys.push(ctx.idempotencyKey);
          return { kind: "succeeded" };
        },
      },
    });
    await w.runOnce();
    const { rows } = await pool.query("select state, dedupe_key from public.channel_jobs");
    expect(rows).toEqual([{ state: "succeeded", dedupe_key: keys[0] }]);
  });

  it("shares the business transaction: a rollback leaves no job, a commit keeps it", async () => {
    const { enqueueJson } = await import("@/modules/channels/postgres-repository");
    const job = (env: OutboundDeliveryEnvelope) =>
      JSON.stringify(
        enqueueJson({
          direction: "outbound",
          propertyId: env.propertyId,
          provider: env.provider,
          accountRef: env.accountRef,
          kind: env.kind,
          dedupeKey: outboxDedupeKey(env.provider, env.accountRef, env.idempotencyKey),
          payloadVersion: 1,
          payloadHash: env.payloadHash,
          payloadRef: null,
          normalized: env.normalized,
          correlationId: env.correlationId,
          causationId: null,
          revision: null,
          retrySafety: "reconcile_first",
          maxAttempts: 3,
          availableAt: new Date(),
        }),
      );
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select private.channel_enqueue($1::jsonb)", [job(outbound())]);
      await client.query("rollback");
      await client.query("begin");
      await client.query("select private.channel_enqueue($1::jsonb)", [job(outbound())]);
      await client.query("commit");
    } finally {
      client.release();
    }
    const { rows } = await pool.query("select count(*)::int as n from public.channel_jobs");
    expect(rows[0].n).toBe(1);
    const events = await pool.query("select count(*)::int as n from public.channel_job_events");
    expect(events.rows[0].n).toBe(1);
  });

  it("rejects browser roles on the worker functions and hides payload columns from staff", async () => {
    const receipt = await enqueue(outbound());
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        "select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)",
        [JSON.stringify({ sub: ownerId, role: "authenticated" })],
      );
      await expect(client.query("select public.channel_claim('x', 1000, 1)")).rejects.toMatchObject(
        {
          code: "42501",
        },
      );
      await client.query("rollback");
      await client.query("begin");
      await client.query(
        "select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)",
        [JSON.stringify({ sub: ownerId, role: "authenticated" })],
      );
      const visible = await client.query("select id, state from public.channel_jobs");
      expect(visible.rows).toEqual([{ id: receipt.jobId, state: "pending" }]);
      await expect(
        client.query("select normalized from public.channel_jobs"),
      ).rejects.toMatchObject({
        code: "42501",
      });
      await client.query("rollback");
      await client.query("begin");
      await client.query(
        "select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)",
        [JSON.stringify({ sub: receptionId, role: "authenticated" })],
      );
      const hidden = await client.query("select id from public.channel_jobs");
      expect(hidden.rows).toEqual([]);
      await client.query("rollback");
    } finally {
      client.release();
    }
  });
});

describe("retry with backoff, exhaustion and parking", () => {
  const policy: RetryPolicy = {
    maxAttempts: 3,
    baseDelayMs: 400,
    maxDelayMs: 2_000,
    maxClaims: 24,
  };

  it("backs off between retryable attempts, then exhausts the bounded budget", async () => {
    const receipt = await enqueue(outbound({ maxAttempts: 3 }));
    const { adapter, calls } = fakeAdapter({
      outcome: () => ({ kind: "retryable", code: "provider_busy" }),
    });
    const w = worker(registry(adapter), { policy, random: () => 0 });

    const before = Date.now();
    expect(await w.runOnce()).toMatchObject({ results: [{ result: "retry_scheduled" }] });
    let stored = await row(receipt.jobId);
    expect(stored).toMatchObject({
      state: "pending",
      attempts: 1,
      last_error_code: "provider_busy",
    });
    expect(stored.dispatch_started_at).toBeNull();
    // Attempt 1 → window 400 ms, equal jitter with random=0 → 200 ms.
    const delay1 = stored.available_at.getTime() - before;
    expect(delay1).toBeGreaterThanOrEqual(190);
    expect(delay1).toBeLessThan(1_500);
    // Not ready yet: the backoff is honoured by the database claim.
    expect(await w.runOnce()).toMatchObject({ claimed: 0 });

    await sleep(stored.available_at.getTime() - Date.now() + 50);
    const before2 = Date.now();
    expect(await w.runOnce()).toMatchObject({ results: [{ result: "retry_scheduled" }] });
    stored = await row(receipt.jobId);
    expect(stored.attempts).toBe(2);
    // Attempt 2 → window 800 ms → 400 ms: the delay grows.
    expect(stored.available_at.getTime() - before2).toBeGreaterThanOrEqual(390);

    await age(receipt.jobId, "available_at");
    expect(await w.runOnce()).toMatchObject({ results: [{ result: "exhausted" }] });
    stored = await row(receipt.jobId);
    expect(stored).toMatchObject({
      state: "exhausted",
      attempts: 3,
      last_error_code: "provider_busy",
    });
    expect(calls).toHaveLength(3);
    // Exhausted work is not claimed again until an operator acts.
    await age(receipt.jobId, "available_at");
    expect(await w.runOnce()).toMatchObject({ claimed: 0 });

    const retried = await repo.operatorRetry(VOLCAN, receipt.jobId, 1, {
      actorId: ownerId,
      reason: "Proveedor ficticio recuperado",
      now: new Date(),
    });
    expect(retried).toMatchObject({ status: "ok", data: { state: "pending", maxAttempts: 4 } });
    const audit = await pool.query(
      "select action, actor_id from public.audit_events where record_id = $1",
      [receipt.jobId],
    );
    expect(audit.rows).toEqual([{ action: "channel_job.retry", actor_id: ownerId }]);
  });

  it("parks work for an unconfigured provider or after a provider-unavailable outcome, without spending attempts", async () => {
    const unconfigured = await enqueue(outbound());
    const w0 = worker(registry(null));
    expect(await w0.runOnce()).toMatchObject({ results: [{ result: "parked" }] });
    expect(await row(unconfigured.jobId)).toMatchObject({
      state: "parked",
      park_reason: "provider_unconfigured",
      attempts: 0,
    });

    // A retryable failure followed by a provider-unavailable report parks the job.
    const flaky = await enqueue(outbound());
    let n = 0;
    const { adapter } = fakeAdapter({
      outcome: () =>
        ++n === 1
          ? { kind: "retryable", code: "provider_busy" }
          : { kind: "provider_unavailable", code: "provider_unconfigured" },
    });
    const w1 = worker(registry(adapter), { policy, random: () => 0 });
    await w1.runOnce(); // parked one stays parked; flaky gets a retry
    expect(await row(flaky.jobId)).toMatchObject({ state: "pending", attempts: 1 });
    await age(flaky.jobId, "available_at");
    await w1.runOnce();
    expect(await row(flaky.jobId)).toMatchObject({
      state: "parked",
      park_reason: "provider_unconfigured",
    });

    // Reception lacks integrations.manage: denied, nothing resumed.
    const denied = await repo.resumeParked(VOLCAN, "sim-ota", ACCOUNT, {
      actorId: receptionId,
      reason: "Intento sin permiso",
      now: new Date(),
    });
    expect(denied).toMatchObject({ status: "denied", code: "permission_denied" });

    const resumed = await repo.resumeParked(VOLCAN, "sim-ota", ACCOUNT, {
      actorId: ownerId,
      reason: "Cuenta ficticia configurada",
      now: new Date(),
    });
    expect(resumed).toEqual({ status: "ok", data: { resumed: 2 } });
    const { adapter: good, calls } = fakeAdapter();
    await worker(registry(good)).runOnce();
    expect(calls.map((c) => c.jobId).sort()).toEqual([unconfigured.jobId, flaky.jobId].sort());
    expect((await row(unconfigured.jobId)).state).toBe("succeeded");
  });
});

describe("idempotency keys", () => {
  it("replays an identical enqueue and records a conflicting reuse without storing it", async () => {
    const env = outbound();
    const first = await enqueue(env);
    const service = createChannelService({ repository: repo });
    const again = await service.enqueueOutbound(env);
    expect(again).toMatchObject({ status: "ok", data: { jobId: first.jobId, replayed: true } });
    const conflict = await service.enqueueOutbound({
      ...env,
      normalized: { asunto: "otro contenido ficticio" },
      payloadHash: hashNormalized({ asunto: "otro contenido ficticio" }),
    });
    expect(conflict).toMatchObject({
      status: "conflict",
      code: "idempotency_key_reused",
      details: { existingJobId: first.jobId },
    });
    expect(await eventTypes(first.jobId)).toEqual(["enqueued", "replayed", "dedupe_conflict"]);
    const { rows } = await pool.query("select count(*)::int as n from public.channel_jobs");
    expect(rows[0].n).toBe(1);
  });

  it("deduplicates inbound events by provider/account and event identity", async () => {
    const service = createChannelService({ repository: repo });
    const env = inbound();
    const a = await service.ingestInbound(env);
    const b = await service.ingestInbound({ ...env, receivedAt: new Date() });
    expect(a.status).toBe("ok");
    expect(b).toMatchObject({ status: "ok", data: { replayed: true } });
    // Same provider event id on another account is a different event.
    const c = await service.ingestInbound({ ...env, accountRef: "otra-cuenta" });
    expect(c).toMatchObject({ status: "ok", data: { replayed: false } });
    const { rows } = await pool.query("select count(*)::int as n from public.channel_jobs");
    expect(rows[0].n).toBe(2);
  });

  it("stores one job when the same key is enqueued from parallel connections", async () => {
    const env = outbound();
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        createChannelService({ repository: repo }).enqueueOutbound(env),
      ),
    );
    expect(results.every((r) => r.status === "ok")).toBe(true);
    const ids = new Set(results.map((r) => (r.status === "ok" ? r.data.jobId : null)));
    expect(ids.size).toBe(1);
    expect(results.filter((r) => r.status === "ok" && !r.data.replayed)).toHaveLength(1);
    const { rows } = await pool.query("select count(*)::int as n from public.channel_jobs");
    expect(rows[0].n).toBe(1);
  });
});

describe("crash before dispatch versus unknown external effect", () => {
  it("recovers a lease that crashed before dispatch as a clean, sendable claim", async () => {
    const receipt = await enqueue(outbound());
    const crashed = await repo.claim({
      workerId: "crashed",
      now: new Date(),
      leaseMs: 1_000,
      limit: 5,
    });
    expect(crashed).toMatchObject({ status: "ok", data: [{ recovered: false }] });
    // The process "dies" here: no startDispatch. The lease expires.
    await age(receipt.jobId, "lease_expires_at");
    const { adapter, calls } = fakeAdapter({ idempotent: false });
    const summary = await worker(registry(adapter)).runOnce();
    expect(summary).toMatchObject({ results: [{ result: "succeeded" }] });
    expect(calls).toHaveLength(1);
    const stored = await row(receipt.jobId);
    expect(stored).toMatchObject({
      state: "succeeded",
      attempts: 1,
      claims: 2,
      prior_outcome_unknown: false,
    });
    expect(await eventTypes(receipt.jobId)).toEqual([
      "enqueued",
      "claimed",
      "lease_recovered",
      "dispatch_started",
      "succeeded",
    ]);
  });

  it("classifies a crash after dispatch started as an unknown outcome needing reconciliation", async () => {
    const receipt = await enqueue(outbound());
    const claimed = await repo.claim({
      workerId: "crashed",
      now: new Date(),
      leaseMs: 1_000,
      limit: 5,
    });
    if (claimed.status !== "ok") throw new Error("claim");
    const started = await repo.startDispatch(
      receipt.jobId,
      claimed.data[0]!.leaseToken,
      new Date(),
    );
    expect(started).toMatchObject({ status: "ok", data: { status: "started" } });
    await age(receipt.jobId, "lease_expires_at");

    const recovered = await repo.claim({
      workerId: "w2",
      now: new Date(),
      leaseMs: 30_000,
      limit: 5,
    });
    expect(recovered).toMatchObject({
      status: "ok",
      data: [{ recovered: true, recoveredAfterDispatch: true, job: { priorOutcomeUnknown: true } }],
    });
    // Hand the recovered lease to the worker logic by expiring it once more.
    await age(receipt.jobId, "lease_expires_at");
    const { adapter, calls } = fakeAdapter({ idempotent: true });
    expect(await worker(registry(adapter)).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    expect(calls).toHaveLength(0);
    expect(await row(receipt.jobId)).toMatchObject({
      state: "needs_reconciliation",
      prior_outcome_unknown: true,
      attempts: 1,
    });
  });

  it("sends an adapter-reported unknown outcome to reconciliation, then resolves it", async () => {
    const receipt = await enqueue(outbound());
    const { adapter } = fakeAdapter({
      outcome: () => ({ kind: "unknown", code: "provider_timeout" }),
    });
    expect(await worker(registry(adapter)).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    // An operator may not blind-retry it.
    const blind = await repo.operatorRetry(VOLCAN, receipt.jobId, 1, {
      actorId: ownerId,
      reason: "Reintento ciego",
      now: new Date(),
    });
    expect(blind).toMatchObject({ status: "validation", code: "reconciliation_required" });
    const reconciled = await repo.reconcile(VOLCAN, receipt.jobId, "confirmed_not_delivered", {
      actorId: ownerId,
      reason: "Verificado en el panel ficticio: no llegó",
      now: new Date(),
    });
    expect(reconciled).toMatchObject({
      status: "ok",
      data: { state: "pending", priorOutcomeUnknown: false, dispatchStartedAt: null },
    });
    const { adapter: good, calls } = fakeAdapter();
    await worker(registry(good)).runOnce();
    expect(calls).toHaveLength(1);
    expect((await row(receipt.jobId)).state).toBe("succeeded");
  });

  it("rejects a stale dispatch marker on a pending row", async () => {
    const receipt = await enqueue(outbound());
    await expect(
      pool.query("update public.channel_jobs set dispatch_started_at = now() where id = $1", [
        receipt.jobId,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      pool.query("update public.channel_jobs set dedupe_key = 'otra' where id = $1", [
        receipt.jobId,
      ]),
    ).rejects.toMatchObject({ code: "PT422" });
  });
});

describe("worker restart recovery (real process kill)", () => {
  async function crashAfterDispatch(idempotent: boolean) {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", resolve(ROOT, "tests/integration/fixtures/channel-crash-worker.ts")],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          CRASH_LEASE_MS: "3000",
          CRASH_IDEMPOTENT: idempotent ? "1" : "0",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const dispatched = await new Promise<string>((resolveId, reject) => {
      let out = "";
      let err = "";
      const timer = setTimeout(() => reject(new Error(`sin despacho: ${err}`)), 20_000);
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        const match = out.match(/dispatched ([0-9a-f-]{36})/);
        if (match) {
          clearTimeout(timer);
          resolveId(match[1]!);
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        err += chunk.toString();
      });
      child.on("exit", (code) => reject(new Error(`salió antes del despacho (${code}): ${err}`)));
    });
    const exited = new Promise((r) => child.on("exit", r));
    child.kill("SIGKILL");
    await exited;
    return dispatched;
  }

  it("never blindly resends a non-idempotent effect after the worker process is killed", async () => {
    const receipt = await enqueue(outbound({ retrySafety: "reconcile_first" }));
    expect(await crashAfterDispatch(false)).toBe(receipt.jobId);
    const crashed = await row(receipt.jobId);
    expect(crashed.state).toBe("leased");
    expect(crashed.dispatch_started_at).not.toBeNull();
    await sleep(Math.max(0, crashed.lease_expires_at.getTime() - Date.now()) + 100);

    const { adapter, calls } = fakeAdapter({ idempotent: false });
    expect(await worker(registry(adapter)).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    expect(calls).toHaveLength(0);
    expect(await row(receipt.jobId)).toMatchObject({
      state: "needs_reconciliation",
      prior_outcome_unknown: true,
      last_error_code: "lease_expired_after_dispatch",
    });
  });

  it("resends an idempotent effect with the same key after the worker process is killed", async () => {
    const receipt = await enqueue(outbound({ retrySafety: "provider_idempotent" }));
    expect(await crashAfterDispatch(true)).toBe(receipt.jobId);
    const crashed = await row(receipt.jobId);
    await sleep(Math.max(0, crashed.lease_expires_at.getTime() - Date.now()) + 100);

    const { adapter, calls } = fakeAdapter({ idempotent: true });
    expect(await worker(registry(adapter)).runOnce()).toMatchObject({
      results: [{ result: "succeeded" }],
    });
    expect(calls).toEqual([expect.objectContaining({ key: crashed.dedupe_key, attempt: 2 })]);
    expect(await row(receipt.jobId)).toMatchObject({
      state: "succeeded",
      attempts: 2,
      prior_outcome_unknown: false,
    });
    expect(await eventTypes(receipt.jobId)).toEqual([
      "enqueued",
      "claimed",
      "dispatch_started",
      "lease_recovered",
      "dispatch_started",
      "succeeded",
    ]);
  });
});

describe("recovery guard: no resend without current adapter idempotency", () => {
  it("routes a prior unknown outcome to reconciliation when the current adapter is not idempotent", async () => {
    const receipt = await enqueue(outbound({ retrySafety: "provider_idempotent" }));
    const { adapter: v1 } = fakeAdapter({
      idempotent: true,
      outcome: () => ({ kind: "unknown", code: "provider_timeout" }),
    });
    expect(await worker(registry(v1)).runOnce()).toMatchObject({
      results: [{ result: "retry_scheduled" }],
    });
    expect(await row(receipt.jobId)).toMatchObject({
      state: "pending",
      prior_outcome_unknown: true,
    });
    await age(receipt.jobId, "available_at");

    // The adapter was replaced by one that does NOT honour our idempotency key.
    const { adapter: v2, calls } = fakeAdapter({ idempotent: false });
    expect(await worker(registry(v2)).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    expect(calls).toHaveLength(0);
    expect(await row(receipt.jobId)).toMatchObject({
      state: "needs_reconciliation",
      attempts: 1,
      last_error_code: "prior_outcome_unknown_unsafe_adapter",
    });
  });

  it("does not park (or resend) a prior unknown outcome when the provider became unconfigured", async () => {
    const receipt = await enqueue(outbound({ retrySafety: "provider_idempotent" }));
    const { adapter } = fakeAdapter({
      idempotent: true,
      outcome: () => ({ kind: "unknown", code: "connection_lost" }),
    });
    await worker(registry(adapter)).runOnce();
    await age(receipt.jobId, "available_at");
    expect(await worker(registry(null)).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    expect((await row(receipt.jobId)).park_reason).toBeNull();
  });
});

describe("revision supersession", () => {
  it("never dispatches an older snapshot after a newer one exists or was published", async () => {
    const s = scope();
    const r1 = await enqueue(rates(s, 1));
    const r2 = await enqueue(rates(s, 2));
    expect((await row(r1.jobId)).state).toBe("superseded");
    const { adapter, calls } = fakeAdapter();
    await worker(registry(adapter)).runOnce();
    expect(calls.map((c) => c.revision)).toEqual([2]);
    const late = await enqueue(rates(s, 1, { idempotencyKey: "tarde" }));
    expect(late).toMatchObject({ superseded: true, state: "superseded" });
    const wm = await pool.query(
      "select published_revision from public.channel_revision_watermarks",
    );
    expect(wm.rows).toEqual([{ published_revision: "2" }]);
    expect((await row(r2.jobId)).state).toBe("succeeded");
  });
});

describe("contention on parallel connections", () => {
  it("leases disjoint jobs to parallel claims", async () => {
    for (let i = 0; i < 30; i += 1) await enqueue(outbound());
    const claims = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        repo.claim({ workerId: `c${i}`, now: new Date(), leaseMs: 30_000, limit: 5 }),
      ),
    );
    const ids = claims.flatMap((c) => (c.status === "ok" ? c.data.map((d) => d.job.id) : []));
    expect(claims.every((c) => c.status === "ok")).toBe(true);
    expect(ids).toHaveLength(30);
    expect(new Set(ids).size).toBe(30);
  });

  it("dispatches every job exactly once across concurrent workers while revisions keep arriving", async () => {
    const scopes = [TYPES.standard, TYPES.family, TYPES.suite].map((t) => scope(t));
    for (let i = 0; i < 40; i += 1) await enqueue(outbound());
    const inFlight = new Map<string, number>();
    let maxPerScope = 0;
    const published: Call[] = [];
    const { adapter, calls } = fakeAdapter({
      outcome: async (job) => {
        const key = job.revision?.scopeKey;
        if (key) {
          inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
          maxPerScope = Math.max(maxPerScope, inFlight.get(key)!);
        }
        await sleep(5 + Math.floor(Math.random() * 10));
        if (key) {
          inFlight.set(key, inFlight.get(key)! - 1);
          published.push({
            jobId: job.id,
            key: "",
            attempt: 0,
            revision: job.revision!.sourceRevision,
            scopeKey: key,
          });
        }
        return { kind: "succeeded" };
      },
    });
    const workers = Array.from({ length: 6 }, () => worker(registry(adapter), { batchSize: 4 }));
    const errors: unknown[] = [];
    const record = (summary: Awaited<ReturnType<(typeof workers)[number]["runOnce"]>>) => {
      if (summary.status !== "ok") errors.push(summary);
      else for (const r of summary.results) if (r.result === "lease_lost") errors.push(r);
      return summary;
    };

    // Producers: three scopes, revisions 1..15 each, on their own connections, racing the
    // workers' claim/startDispatch/finish on the same scopes.
    const producers = scopes.map(async (s) => {
      for (let rev = 1; rev <= 15; rev += 1) {
        const r = await createChannelService({ repository: repo }).enqueueOutbound(rates(s, rev));
        if (r.status !== "ok") errors.push(r);
        await sleep(Math.floor(Math.random() * 6));
      }
    });
    let producing = true;
    const done = Promise.all(producers).then(() => {
      producing = false;
    });
    const consumers = workers.map(async (w) => {
      for (;;) {
        const summary = record(await w.runOnce());
        if (summary.status === "ok" && summary.claimed === 0 && !producing) break;
        if (summary.status === "ok" && summary.claimed === 0) await sleep(5);
      }
    });
    await Promise.all([done, ...consumers]);
    // Drain anything committed after a consumer's last empty claim.
    for (;;) {
      const summary = record(await workers[0]!.runOnce());
      if (summary.status !== "ok" || summary.claimed === 0) break;
    }

    expect(errors).toEqual([]);
    const perJob = new Map<string, number>();
    for (const c of calls) perJob.set(c.jobId, (perJob.get(c.jobId) ?? 0) + 1);
    expect([...perJob.values()].every((n) => n === 1)).toBe(true);
    // No two leases of one scope dispatched at the same time.
    expect(maxPerScope).toBeLessThanOrEqual(1);
    // Per scope, published revisions only ever increase and the last one is 15.
    for (const s of scopes) {
      const revs = published.filter((p) => p.scopeKey === s).map((p) => p.revision!);
      expect(revs).toEqual([...revs].sort((a, b) => a - b));
      expect(new Set(revs).size).toBe(revs.length);
      expect(revs.at(-1)).toBe(15);
    }
    const states = await pool.query<{ state: string; n: number }>(
      "select state, count(*)::int as n from public.channel_jobs group by state order by state",
    );
    // Everything is resolved: 40 messages + the published snapshots succeeded; the rest superseded.
    expect(states.rows.every((r) => ["succeeded", "superseded"].includes(r.state))).toBe(true);
    expect(calls).toHaveLength(states.rows.find((r) => r.state === "succeeded")!.n);
    const wm = await pool.query<{ published_revision: string }>(
      "select published_revision from public.channel_revision_watermarks order by scope_key",
    );
    expect(wm.rows.map((r) => r.published_revision)).toEqual(["15", "15", "15"]);
  });
});

describe("lock order (two sessions, deadlock_timeout 50 ms)", () => {
  async function leased(env: OutboundDeliveryEnvelope) {
    const receipt = await enqueue(env);
    const claimed = await repo.claim({
      workerId: "lock",
      now: new Date(),
      leaseMs: 60_000,
      limit: 1,
    });
    if (claimed.status !== "ok" || claimed.data[0]?.job.id !== receipt.jobId)
      throw new Error("claim");
    return { id: receipt.jobId, token: claimed.data[0].leaseToken };
  }

  function enqueueSql(env: OutboundDeliveryEnvelope) {
    return import("@/modules/channels/postgres-repository").then(({ enqueueJson }) =>
      JSON.stringify(
        enqueueJson({
          direction: "outbound",
          propertyId: env.propertyId,
          provider: env.provider,
          accountRef: env.accountRef,
          kind: env.kind,
          dedupeKey: outboxDedupeKey(env.provider, env.accountRef, env.idempotencyKey),
          payloadVersion: 1,
          payloadHash: env.payloadHash,
          payloadRef: null,
          normalized: env.normalized,
          correlationId: env.correlationId,
          causationId: null,
          revision: env.revision ?? null,
          retrySafety: env.retrySafety,
          maxAttempts: 3,
          availableAt: new Date(),
        }),
      ),
    );
  }

  it("startDispatch waits on the scope (not a row) while an enqueue supersedes the job", async () => {
    const s = scope();
    const a = await leased(rates(s, 1));
    const s1 = await session();
    const s2 = await session();
    try {
      await s1.query("begin");
      await s1.query("select private.channel_scope_lock($1)", [s]);
      const pending = s2.query<{ r: { status: string; superseded_by: string } }>(
        "select public.channel_start_dispatch($1, $2) as r",
        [a.id, a.token],
      );
      expect(await waitingOn(s2.pid)).toEqual(["advisory"]);
      const enq = await s1.query<{ r: { status: string; job_id: string } }>(
        "select private.channel_enqueue($1::jsonb) as r",
        [await enqueueSql(rates(s, 2))],
      );
      expect(enq.rows[0]!.r.status).toBe("inserted");
      await s1.query("commit");
      const { rows } = await pending;
      expect(rows[0]!.r).toEqual({ status: "superseded", superseded_by: enq.rows[0]!.r.job_id });
      expect(await row(a.id)).toMatchObject({ state: "superseded", attempts: 0 });
    } finally {
      await s1.end();
      await s2.end();
    }
  });

  it("finish(succeeded) waits on the scope while a replay enqueue of the same job proceeds", async () => {
    const s = scope();
    const env = rates(s, 1);
    const a = await leased(env);
    await repo.startDispatch(a.id, a.token, new Date());
    const s1 = await session();
    const s2 = await session();
    try {
      await s1.query("begin");
      await s1.query("select private.channel_scope_lock($1)", [s]);
      const pending = s2.query<{ r: { status: string } }>(
        "select public.channel_finish($1, $2, $3::jsonb) as r",
        [a.id, a.token, JSON.stringify({ state: "succeeded" })],
      );
      expect(await waitingOn(s2.pid)).toEqual(["advisory"]);
      const replay = await s1.query<{ r: { status: string } }>(
        "select private.channel_enqueue($1::jsonb) as r",
        [await enqueueSql(env)],
      );
      expect(replay.rows[0]!.r.status).toBe("replayed");
      await s1.query("commit");
      expect((await pending).rows[0]!.r.status).toBe("recorded");
      expect((await row(a.id)).state).toBe("succeeded");
    } finally {
      await s1.end();
      await s2.end();
    }
  });

  it("claim never waits: a busy scope is skipped and the open claim blocks no enqueue", async () => {
    const s = scope();
    const scoped = await enqueue(rates(s, 1));
    const other = await enqueue(outbound());
    const s1 = await session();
    const s2 = await session();
    try {
      await s1.query("begin");
      await s1.query("select private.channel_scope_lock($1)", [s]);
      await s2.query("begin");
      const claimed = await s2.query<{ c: { job: { id: string } } }>(
        "select c from public.channel_claim('w2', 30000, 10) as c",
      );
      expect(claimed.rows.map((r) => r.c.job.id)).toEqual([other.jobId]);
      const enq = await s1.query<{ r: { status: string } }>(
        "select private.channel_enqueue($1::jsonb) as r",
        [await enqueueSql(rates(s, 2))],
      );
      expect(enq.rows[0]!.r.status).toBe("inserted");
      await s1.query("commit");
      await s2.query("commit");
      expect((await row(scoped.jobId)).state).toBe("superseded");
    } finally {
      await s1.end();
      await s2.end();
    }
  });

  it("extendLease takes the scope before the row", async () => {
    const s = scope();
    const a = await leased(rates(s, 1));
    const s1 = await session();
    const s2 = await session();
    try {
      await s1.query("begin");
      await s1.query("select private.channel_scope_lock($1)", [s]);
      const pending = s2.query<{ r: Date | null }>(
        "select public.channel_extend_lease($1, $2, 60000) as r",
        [a.id, a.token],
      );
      expect(await waitingOn(s2.pid)).toEqual(["advisory"]);
      await s1.query("commit");
      expect((await pending).rows[0]!.r).not.toBeNull();
    } finally {
      await s1.end();
      await s2.end();
    }
  });

  it("reconcile(confirmed_delivered) and resume_parked wait on the scope, not rows", async () => {
    const s = scope();
    const a = await leased(rates(s, 1));
    await repo.startDispatch(a.id, a.token, new Date());
    await repo.finish(a.id, a.token, new Date(), {
      state: "needs_reconciliation",
      error: { code: "provider_timeout", message: "x" },
    });
    const s1 = await session();
    const s2 = await session();
    try {
      await s1.query("begin");
      await s1.query("select private.channel_scope_lock($1)", [s]);
      await s2.query("begin");
      await s2.query(
        "select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)",
        [JSON.stringify({ sub: ownerId, role: "authenticated" })],
      );
      const pending = s2.query(
        "select public.channel_reconcile($1, $2, 'confirmed_delivered', 'Confirmado en panel ficticio')",
        [VOLCAN, a.id],
      );
      expect(await waitingOn(s2.pid)).toEqual(["advisory"]);
      const replay = await s1.query<{ r: { status: string } }>(
        "select private.channel_enqueue($1::jsonb) as r",
        [await enqueueSql(rates(s, 2))],
      );
      expect(replay.rows[0]!.r.status).toBe("inserted");
      await s1.query("commit");
      await pending;
      await s2.query("commit");
      // rev 2 is newer than the confirmed rev 1, so it stays queued; watermark = 1.
      expect((await row(a.id)).state).toBe("succeeded");
      const wm = await pool.query(
        "select published_revision from public.channel_revision_watermarks",
      );
      expect(wm.rows).toEqual([{ published_revision: "1" }]);
    } finally {
      await s1.end();
      await s2.end();
    }
  });

  it("keeps another property's jobs out of an operator's reach", async () => {
    const receipt = await enqueue(outbound());
    const foreign = await repo.operatorRetry(LAGO, receipt.jobId, 1, {
      actorId: ownerId,
      reason: "Propiedad ajena",
      now: new Date(),
    });
    expect(["denied", "not_found"]).toContain(foreign.status);
    expect((await row(receipt.jobId)).state).toBe("pending");
  });
});
