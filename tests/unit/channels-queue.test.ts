// P13 UNIT EVIDENCE: deterministic channel queue/worker logic against an in-memory fake store
// (tests/unit/fixtures/channel-memory-repository.ts) with an injected clock and handlers.
// This does not prove Postgres locking/lease behavior; the real-DB evidence for the canonical
// migration is tests/integration/channel-jobs.test.ts.
import { describe, expect, it, vi } from "vitest";
import type { Actor, Permission } from "@/contracts/access";
import {
  backoffDelayMs,
  createChannelService,
  createStaticProviderRegistry,
  createUnavailableChannelRepository,
  DEFAULT_RETRY_POLICY,
  describeJobForLog,
  hashNormalized,
  inboxDedupeKey,
  inventoryScopeKey,
  outboxDedupeKey,
  type HandlerOutcome,
  type InboundEventEnvelope,
  type InboundHandler,
  type OutboundAdapter,
  type OutboundDeliveryEnvelope,
  type RetryPolicy,
} from "@/modules/channels";
import { createChannelWorker } from "@/workers/channel-worker";
import { createMemoryChannelRepository } from "./fixtures/channel-memory-repository";

const PROPERTY = "11111111-1111-4111-8111-111111111111";
const OTHER_PROPERTY = "22222222-2222-4222-8222-222222222222";
const SECRET_MARKER = "Huésped Ficticio Secreto 555-0100";

function fakeClock(start = "2026-11-02T12:00:00.000Z") {
  let t = new Date(start).getTime();
  return {
    now: () => new Date(t),
    advance(ms: number) {
      t += ms;
    },
  };
}

function actor(permissions: Permission[] = ["integrations.manage"], propertyId = PROPERTY): Actor {
  return {
    userId: "user-owner",
    email: null,
    displayName: "Dueña Ficticia",
    role: "owner",
    property: {
      id: propertyId,
      slug: "demo",
      name: "Posada Demo",
      timezone: "America/Costa_Rica",
      defaultCurrency: "USD",
      isFixture: true,
    },
    permissions: new Set(permissions),
  };
}

function inbound(overrides: Partial<InboundEventEnvelope> = {}): InboundEventEnvelope {
  const normalized = { reservationRef: "R-1001", guestName: SECRET_MARKER };
  return {
    provider: "sim-ota",
    accountRef: "acct-1",
    propertyId: PROPERTY,
    kind: "reservation.upsert",
    providerEventId: "evt-1",
    payloadVersion: 1,
    payloadHash: hashNormalized(normalized),
    payloadRef: "private://inbox/evt-1",
    normalized,
    correlationId: "corr-in-1",
    receivedAt: new Date("2026-11-02T12:00:00.000Z"),
    ...overrides,
  };
}

function outbound(overrides: Partial<OutboundDeliveryEnvelope> = {}): OutboundDeliveryEnvelope {
  const normalized = { body: SECRET_MARKER };
  return {
    provider: "sim-ota",
    accountRef: "acct-1",
    propertyId: PROPERTY,
    kind: "message.send",
    idempotencyKey: "msg-1",
    payloadVersion: 1,
    payloadHash: hashNormalized(normalized),
    normalized,
    correlationId: "corr-out-1",
    retrySafety: "reconcile_first",
    ...overrides,
  };
}

function inventory(rev: number, overrides: Partial<OutboundDeliveryEnvelope> = {}) {
  const scopeKey = inventoryScopeKey({
    provider: "sim-ota",
    accountRef: "acct-1",
    propertyId: PROPERTY,
    roomTypeId: "rt-standard",
  });
  const normalized = { available: rev, revision: rev };
  return outbound({
    kind: "inventory.publish",
    idempotencyKey: `inv-${rev}`,
    normalized,
    payloadHash: hashNormalized(normalized),
    revision: { scopeKey, sourceRevision: rev },
    retrySafety: "provider_idempotent",
    ...overrides,
  });
}

function adapter(
  deliver: (rev: number | undefined) => Promise<HandlerOutcome>,
  opts: { kinds?: string[]; idempotent?: boolean } = {},
): OutboundAdapter & { calls: (number | undefined)[] } {
  const calls: (number | undefined)[] = [];
  return {
    provider: "sim-ota",
    capabilities: {
      outboundKinds: new Set(opts.kinds ?? ["message.send", "inventory.publish"]),
      idempotentDelivery: opts.idempotent ?? true,
    },
    calls,
    deliver: async (job) => {
      calls.push(job.revision?.sourceRevision);
      return deliver(job.revision?.sourceRevision);
    },
  };
}

const ok = async (): Promise<HandlerOutcome> => ({ kind: "succeeded", externalRef: "remote-1" });

function setup(
  opts: {
    handlers?: Record<string, InboundHandler>;
    adapters?: OutboundAdapter[];
    policy?: RetryPolicy;
    leaseMs?: number;
  } = {},
) {
  const clock = fakeClock();
  const repository = createMemoryChannelRepository();
  const service = createChannelService({ repository, clock, policy: opts.policy });
  const logs: string[] = [];
  const makeWorker = (workerId: string) =>
    createChannelWorker({
      workerId,
      repository,
      clock,
      policy: opts.policy,
      leaseMs: opts.leaseMs ?? 30_000,
      random: () => 0.5,
      providers: createStaticProviderRegistry(
        (opts.adapters ?? []).map((a) => ({ accountRef: "acct-1", adapter: a })),
      ),
      inboundHandlers: opts.handlers ?? {},
      logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    });
  return { clock, repository, service, logs, makeWorker };
}

function expectOk<T>(result: { status: string; data?: T }): T {
  expect(result.status).toBe("ok");
  return (result as { data: T }).data;
}

describe("deduplication keys", () => {
  it("scopes inbox keys by provider and account, and encodes separators", () => {
    const a = inboxDedupeKey({ provider: "p", accountRef: "a", providerEventId: "e:1" });
    expect(a).toBe("inbox:v1:p:a:evt:e%3A1");
    expect(inboxDedupeKey({ provider: "p", accountRef: "b", providerEventId: "e:1" })).not.toBe(a);
    expect(inboxDedupeKey({ provider: "p:a", accountRef: "evt", providerEventId: "e:1" })).not.toBe(
      a,
    );
    expect(
      inboxDedupeKey({
        provider: "p",
        accountRef: "a",
        providerReference: "R1",
        providerVersion: "3",
      }),
    ).toBe("inbox:v1:p:a:ref:R1@3");
    expect(outboxDedupeKey("p", "a", "k")).toBe("outbox:v1:p:a:k");
  });

  it("rejects a provider reference without a version", () => {
    expect(() =>
      inboxDedupeKey({ provider: "p", accountRef: "a", providerReference: "R1" }),
    ).toThrow("event_version_required");
  });

  it("hashes normalized payloads independently of key order", () => {
    expect(hashNormalized({ a: 1, b: { c: 2, d: 3 } })).toBe(
      hashNormalized({ b: { d: 3, c: 2 }, a: 1 }),
    );
  });
});

describe("inbox ingest", () => {
  it("treats an exact replay as idempotent and a conflicting reuse as an explicit conflict", async () => {
    const { service, repository } = setup();
    const first = expectOk(await service.ingestInbound(inbound()));
    expect(first.replayed).toBe(false);
    const replay = expectOk(await service.ingestInbound(inbound()));
    expect(replay).toMatchObject({ jobId: first.jobId, replayed: true });

    const changed = { reservationRef: "R-1001", guestName: "Otro" };
    const conflict = await service.ingestInbound(
      inbound({ normalized: changed, payloadHash: hashNormalized(changed) }),
    );
    expect(conflict).toMatchObject({ status: "conflict", code: "idempotency_key_reused" });
    expect(repository.all()).toHaveLength(1);
    expect(repository.events().map((e) => e.type)).toEqual([
      "enqueued",
      "replayed",
      "dedupe_conflict",
    ]);
  });

  it("keeps identical event ids from different accounts apart", async () => {
    const { service, repository } = setup();
    await service.ingestInbound(inbound());
    await service.ingestInbound(inbound({ accountRef: "acct-2" }));
    expect(repository.all()).toHaveLength(2);
  });

  it("rejects events that cannot be deduplicated or carry an invalid hash", async () => {
    const { service } = setup();
    expect(await service.ingestInbound(inbound({ providerEventId: null }))).toMatchObject({
      status: "validation",
      code: "event_identity_required",
    });
    expect(await service.ingestInbound(inbound({ payloadHash: "abc" }))).toMatchObject({
      status: "validation",
      code: "payload_hash_invalid",
    });
  });
});

describe("claims and leases", () => {
  it("never lets two concurrent workers execute the same job", async () => {
    const handler = vi.fn(async () => ({ kind: "succeeded" }) as const);
    const { service, makeWorker } = setup({ handlers: { "reservation.upsert": handler } });
    for (let i = 0; i < 5; i++)
      await service.ingestInbound(inbound({ providerEventId: `evt-${i}` }));
    const [a, b] = await Promise.all([makeWorker("w-a").runOnce(), makeWorker("w-b").runOnce()]);
    const claimed = (a.status === "ok" ? a.claimed : 0) + (b.status === "ok" ? b.claimed : 0);
    expect(claimed).toBe(5);
    expect(handler).toHaveBeenCalledTimes(5);
    expect(
      new Set(handler.mock.calls.map((c) => (c as unknown[])[0] as { id: string }).map((j) => j.id))
        .size,
    ).toBe(5);
  });

  it("keeps an active lease exclusive and recovers it only after expiry", async () => {
    const handler = vi.fn(async () => ({ kind: "succeeded" }) as const);
    const { service, repository, clock, makeWorker } = setup({
      handlers: { "reservation.upsert": handler },
    });
    await service.ingestInbound(inbound());
    // Worker A claims and then "crashes" before recording anything.
    const crashed = expectOk(
      await repository.claim({ workerId: "w-a", now: clock.now(), leaseMs: 30_000, limit: 10 }),
    );
    expect(crashed).toHaveLength(1);

    const restarted = makeWorker("w-b");
    clock.advance(29_000);
    expect(await restarted.runOnce()).toMatchObject({ status: "ok", claimed: 0 });
    clock.advance(1_000);
    const recovered = await restarted.runOnce();
    expect(recovered).toMatchObject({
      status: "ok",
      claimed: 1,
      results: [{ result: "succeeded" }],
    });
    expect(handler).toHaveBeenCalledTimes(1);

    // The crashed worker's stale token can no longer record an outcome.
    const late = await repository.finish(crashed[0]!.job.id, crashed[0]!.leaseToken, clock.now(), {
      state: "failed",
      error: { code: "x", message: "x" },
    });
    expect(late).toEqual({ status: "ok", data: { status: "lease_lost" } });
    expect(repository.events().some((e) => e.type === "lease_recovered")).toBe(true);
  });

  it("bounds lease length", async () => {
    const { makeWorker } = setup({ leaseMs: 24 * 3_600_000 });
    expect(makeWorker("w").leaseMs).toBe(5 * 60_000);
  });

  it("exhausts a job that keeps getting claimed without a recorded outcome", async () => {
    const policy = { ...DEFAULT_RETRY_POLICY, maxClaims: 2 };
    const { service, repository, clock, makeWorker } = setup({
      policy,
      handlers: { "reservation.upsert": ok },
    });
    await service.ingestInbound(inbound());
    for (let i = 0; i < 2; i++) {
      await repository.claim({ workerId: "w-crash", now: clock.now(), leaseMs: 1_000, limit: 1 });
      clock.advance(1_000);
    }
    const run = await makeWorker("w").runOnce();
    expect(run).toMatchObject({ results: [{ result: "exhausted" }] });
    expect(repository.all()[0]).toMatchObject({
      state: "exhausted",
      lastError: { code: "lease_recovery_limit" },
    });
  });
});

describe("restart recovery after dispatch started", () => {
  async function crashMidDelivery(
    retrySafety: "reconcile_first" | "provider_idempotent",
    idempotent: boolean,
  ) {
    const remote = adapter(ok, { idempotent });
    const ctx = setup({ adapters: [remote] });
    await ctx.service.enqueueOutbound(outbound({ retrySafety }));
    const [claim] = expectOk(
      await ctx.repository.claim({
        workerId: "w-a",
        now: ctx.clock.now(),
        leaseMs: 30_000,
        limit: 1,
      }),
    );
    await ctx.repository.startDispatch(claim!.job.id, claim!.leaseToken, ctx.clock.now());
    ctx.clock.advance(30_000);
    const run = await ctx.makeWorker("w-b").runOnce();
    return { ...ctx, remote, run };
  }

  it("does not resend a non-idempotent effect; it requires reconciliation", async () => {
    const { remote, run, repository } = await crashMidDelivery("reconcile_first", true);
    expect(run).toMatchObject({ results: [{ result: "needs_reconciliation" }] });
    expect(remote.calls).toHaveLength(0);
    expect(repository.all()[0]!.lastError?.code).toBe("lease_expired_after_dispatch");
  });

  it("re-dispatches a provider-idempotent effect with the same key", async () => {
    const { remote, run, repository } = await crashMidDelivery("provider_idempotent", true);
    expect(run).toMatchObject({ results: [{ result: "succeeded" }] });
    expect(remote.calls).toHaveLength(1);
    expect(repository.all()[0]!.attempts).toBe(2);
  });
});

describe("bounded retry and backoff", () => {
  it("computes exponential backoff with jitter capped at the maximum", () => {
    const p = DEFAULT_RETRY_POLICY;
    expect(backoffDelayMs(1, p, () => 0)).toBe(2_500);
    expect(backoffDelayMs(1, p, () => 1)).toBe(5_000);
    expect(backoffDelayMs(3, p, () => 0.5)).toBe(15_000);
    expect(backoffDelayMs(50, p, () => 1)).toBe(p.maxDelayMs);
  });

  it("schedules retries, waits for backoff and exhausts after the attempt budget", async () => {
    const policy = { ...DEFAULT_RETRY_POLICY, maxAttempts: 3 };
    const handler = vi.fn(async (): Promise<HandlerOutcome> => ({
      kind: "retryable",
      code: "db_busy",
    }));
    const { service, repository, clock, makeWorker } = setup({
      policy,
      handlers: { "reservation.upsert": handler },
    });
    await service.ingestInbound(inbound());
    const worker = makeWorker("w");

    expect(await worker.runOnce()).toMatchObject({ results: [{ result: "retry_scheduled" }] });
    const job = repository.all()[0]!;
    expect(job.availableAt.getTime() - clock.now().getTime()).toBe(3_750); // window 5s, r=0.5
    expect(await worker.runOnce()).toMatchObject({ claimed: 0 });
    clock.advance(3_750);
    expect(await worker.runOnce()).toMatchObject({ results: [{ result: "retry_scheduled" }] });
    clock.advance(60_000);
    expect(await worker.runOnce()).toMatchObject({ results: [{ result: "exhausted" }] });
    expect(handler).toHaveBeenCalledTimes(3);
    clock.advance(3_600_000);
    expect(await worker.runOnce()).toMatchObject({ claimed: 0 });

    // Operator-owned retry path: permission and reason required, then new budget.
    expect(await service.operatorRetry(actor([]), job.id, "proveedor estable")).toMatchObject({
      status: "denied",
    });
    expect(await service.operatorRetry(actor(), job.id, "")).toMatchObject({
      code: "reason_required",
    });
    expect(
      await service.operatorRetry(
        actor(["integrations.manage"], OTHER_PROPERTY),
        job.id,
        "motivo válido",
      ),
    ).toMatchObject({ status: "not_found" });
    expect(
      expectOk(await service.operatorRetry(actor(), job.id, "base de datos recuperada", 1)),
    ).toMatchObject({
      state: "pending",
      maxAttempts: 4,
    });
    handler.mockResolvedValueOnce({ kind: "succeeded" });
    expect(await worker.runOnce()).toMatchObject({ results: [{ result: "succeeded" }] });
    expect(repository.events().find((e) => e.type === "operator_retry")).toMatchObject({
      actorId: "user-owner",
      reason: "base de datos recuperada",
    });
  });

  it("honours a provider retry-after hint within the maximum delay", async () => {
    const handler = async (): Promise<HandlerOutcome> => ({
      kind: "retryable",
      code: "rate_limited",
      retryAfterMs: 120_000,
    });
    const { service, repository, clock, makeWorker } = setup({
      handlers: { "reservation.upsert": handler },
    });
    await service.ingestInbound(inbound());
    await makeWorker("w").runOnce();
    expect(repository.all()[0]!.availableAt.getTime() - clock.now().getTime()).toBe(120_000);
  });
});

describe("terminal and unknown outcomes", () => {
  it("records a terminal rejection as failed without retrying", async () => {
    const remote = adapter(async () => ({ kind: "terminal", code: "provider_rejected" }));
    const { service, repository, clock, makeWorker } = setup({ adapters: [remote] });
    await service.enqueueOutbound(outbound());
    expect(await makeWorker("w").runOnce()).toMatchObject({ results: [{ result: "failed" }] });
    clock.advance(3_600_000);
    expect(await makeWorker("w").runOnce()).toMatchObject({ claimed: 0 });
    expect(remote.calls).toHaveLength(1);
    expect(repository.all()[0]).toMatchObject({
      state: "failed",
      lastError: { code: "provider_rejected" },
    });
  });

  it("treats a timeout as unknown, refuses blind retry and resolves through reconciliation", async () => {
    let outcome: HandlerOutcome = { kind: "unknown", code: "provider_timeout" };
    const remote = adapter(async () => outcome);
    const { service, repository, makeWorker } = setup({ adapters: [remote] });
    await service.enqueueOutbound(outbound());
    const worker = makeWorker("w");
    expect(await worker.runOnce()).toMatchObject({ results: [{ result: "needs_reconciliation" }] });
    const jobId = repository.all()[0]!.id;

    expect(await service.operatorRetry(actor(), jobId, "reintentar")).toMatchObject({
      code: "reconciliation_required",
    });
    expect(await service.reconcile(actor(), jobId, "confirmed_not_delivered", "")).toMatchObject({
      code: "reason_required",
    });
    expect(
      expectOk(
        await service.reconcile(
          actor(),
          jobId,
          "confirmed_not_delivered",
          "Panel del proveedor sin envío",
        ),
      ),
    ).toMatchObject({ state: "pending" });
    outcome = { kind: "succeeded", externalRef: "remote-9" };
    expect(await worker.runOnce()).toMatchObject({ results: [{ result: "succeeded" }] });
    expect(remote.calls).toHaveLength(2);
  });

  it("can confirm delivery during reconciliation without resending", async () => {
    const remote = adapter(async () => ({ kind: "unknown", code: "connection_lost" }));
    const { service, repository, makeWorker } = setup({ adapters: [remote] });
    await service.enqueueOutbound(outbound());
    await makeWorker("w").runOnce();
    const jobId = repository.all()[0]!.id;
    expect(
      expectOk(
        await service.reconcile(
          actor(),
          jobId,
          "confirmed_delivered",
          "Visto en el panel del proveedor",
        ),
      ),
    ).toMatchObject({ state: "succeeded" });
    expect(remote.calls).toHaveLength(1);
  });

  it("does not trust a job's idempotency claim unless the adapter supports it", async () => {
    const remote = adapter(async () => ({ kind: "unknown", code: "provider_timeout" }), {
      idempotent: false,
    });
    const { service, makeWorker } = setup({ adapters: [remote] });
    await service.enqueueOutbound(outbound({ retrySafety: "provider_idempotent" }));
    expect(await makeWorker("w").runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
  });

  it("maps a thrown outbound adapter error to unknown and an inbound handler error to retry", async () => {
    const remote = adapter(async () => {
      throw new Error(`fallo con ${SECRET_MARKER}`);
    });
    const throwing: InboundHandler = async () => {
      throw new Error(`fallo con ${SECRET_MARKER}`);
    };
    const { service, repository, makeWorker, logs } = setup({
      adapters: [remote],
      handlers: { "reservation.upsert": throwing },
    });
    await service.enqueueOutbound(outbound());
    await service.ingestInbound(inbound());
    await makeWorker("w").runOnce();
    const byDir = Object.fromEntries(repository.all().map((j) => [j.direction, j]));
    expect(byDir.outbound).toMatchObject({
      state: "needs_reconciliation",
      lastError: { code: "handler_exception" },
    });
    expect(byDir.inbound).toMatchObject({
      state: "pending",
      lastError: { code: "handler_exception" },
    });
    // Untrusted payload/exception text never reaches logs or stored errors.
    expect(logs.join("\n")).not.toContain(SECRET_MARKER);
    expect(JSON.stringify(repository.all().map((j) => j.lastError))).not.toContain(SECRET_MARKER);
    expect(JSON.stringify(repository.events())).not.toContain(SECRET_MARKER);
    expect(describeJobForLog(byDir.inbound!)).not.toContain(SECRET_MARKER);
  });

  it("stops waiting on a handler at the lease deadline", async () => {
    const hanging: InboundHandler = () => new Promise(() => {});
    const { service, repository, makeWorker } = setup({
      handlers: { "reservation.upsert": hanging },
      leaseMs: 1_000,
    });
    await service.ingestInbound(inbound());
    await makeWorker("w").runOnce();
    expect(repository.all()[0]).toMatchObject({
      state: "pending",
      lastError: { code: "handler_timeout" },
    });
  });
});

describe("stale revision supersession", () => {
  it("requires a source revision for full-state publication", async () => {
    const { service } = setup();
    expect(await service.enqueueOutbound(inventory(1, { revision: null }))).toMatchObject({
      status: "validation",
      code: "source_revision_required",
    });
  });

  it("supersedes a queued older snapshot and rejects a late older enqueue", async () => {
    const remote = adapter(ok);
    const { service, makeWorker, repository } = setup({ adapters: [remote] });
    await service.enqueueOutbound(inventory(3));
    const newer = expectOk(await service.enqueueOutbound(inventory(5)));
    const late = expectOk(await service.enqueueOutbound(inventory(4)));
    expect(newer.superseded).toBe(false);
    expect(late).toMatchObject({ superseded: true, state: "superseded" });
    await makeWorker("w").runOnce();
    expect(remote.calls).toEqual([5]);
    expect(repository.watermark(inventory(5).revision!.scopeKey)).toBe(5);
    // After publication, an older snapshot can never be queued again.
    expect(expectOk(await service.enqueueOutbound(inventory(2)))).toMatchObject({
      superseded: true,
    });
  });

  it("supersedes a leased older snapshot that has not started dispatch", async () => {
    const remote = adapter(ok);
    const { service, repository, clock, makeWorker } = setup({ adapters: [remote] });
    await service.enqueueOutbound(inventory(1));
    const [claim] = expectOk(
      await repository.claim({ workerId: "w-a", now: clock.now(), leaseMs: 30_000, limit: 1 }),
    );
    await service.enqueueOutbound(inventory(2));
    expect(
      expectOk(await repository.startDispatch(claim!.job.id, claim!.leaseToken, clock.now())),
    ).toMatchObject({
      status: "superseded",
    });
    await makeWorker("w-b").runOnce();
    expect(remote.calls).toEqual([2]);
  });

  it("serializes a scope while an older snapshot is in flight, then publishes the newer one", async () => {
    let release!: (o: HandlerOutcome) => void;
    const calls: number[] = [];
    const remote = adapter(async (rev) => {
      calls.push(rev!);
      if (rev === 4) return new Promise<HandlerOutcome>((r) => (release = r));
      return { kind: "succeeded" };
    });
    const { service, repository, makeWorker } = setup({ adapters: [remote] });
    await service.enqueueOutbound(inventory(4));
    const first = makeWorker("w-a").runOnce();
    await vi.waitFor(() => expect(calls).toEqual([4]));
    await service.enqueueOutbound(inventory(5));
    // Rev 5 is not dispatched concurrently with the in-flight rev 4.
    expect(await makeWorker("w-b").runOnce()).toMatchObject({ claimed: 0 });
    release({ kind: "unknown", code: "provider_timeout" });
    await first;
    expect(await makeWorker("w-b").runOnce()).toMatchObject({ results: [{ result: "succeeded" }] });
    expect(calls).toEqual([4, 5]);
    // The unresolved older snapshot is obsolete once the newer full state is published.
    const states = Object.fromEntries(
      repository.all().map((j) => [j.revision!.sourceRevision, j.state]),
    );
    expect(states).toEqual({ 4: "superseded", 5: "succeeded" });
    expect(repository.watermark(inventory(5).revision!.scopeKey)).toBe(5);
  });
});

describe("provider unavailable and missing configuration", () => {
  it("parks work for an unconfigured provider without consuming attempts, then resumes", async () => {
    const { service, repository, clock, makeWorker } = setup();
    await service.enqueueOutbound(outbound());
    expect(await makeWorker("w").runOnce()).toMatchObject({ results: [{ result: "parked" }] });
    const parked = repository.all()[0]!;
    expect(parked).toMatchObject({
      state: "parked",
      parkReason: "provider_unconfigured",
      attempts: 0,
    });
    clock.advance(3_600_000);
    expect(await makeWorker("w").runOnce()).toMatchObject({ claimed: 0 });
    expect(expectOk(await service.listAttention(actor())).map((j) => j.id)).toContain(parked.id);

    // Owner configures the provider later (a later task); resuming dispatches through it.
    const remote = adapter(ok);
    const configured = createChannelWorker({
      workerId: "w2",
      repository,
      clock,
      providers: createStaticProviderRegistry([{ accountRef: "acct-1", adapter: remote }]),
      inboundHandlers: {},
    });
    expect(
      expectOk(
        await service.resumeProvider(actor(), "sim-ota", "acct-1", "cuenta de prueba configurada"),
      ),
    ).toEqual({ resumed: 1 });
    expect(await configured.runOnce()).toMatchObject({ results: [{ result: "succeeded" }] });
  });

  it("parks unsupported capabilities and inbound kinds without a domain handler", async () => {
    const remote = adapter(ok, { kinds: ["message.send"] });
    const { service, repository, makeWorker } = setup({ adapters: [remote] });
    await service.enqueueOutbound(inventory(1));
    await service.ingestInbound(inbound({ kind: "reservation.cancel" }));
    await makeWorker("w").runOnce();
    const reasons = repository.all().map((j) => [j.state, j.parkReason]);
    expect(reasons).toEqual(
      expect.arrayContaining([
        ["parked", "capability_unsupported"],
        ["parked", "handler_missing"],
      ]),
    );
    expect(remote.calls).toHaveLength(0);
  });

  it("reports an explicit pending state when the worker has no store configured", async () => {
    const repository = createUnavailableChannelRepository();
    const service = createChannelService({ repository });
    expect(await service.ingestInbound(inbound())).toMatchObject({
      status: "provider_pending",
      code: "channel_store_unconfigured",
    });
    const worker = createChannelWorker({
      workerId: "w",
      repository,
      providers: createStaticProviderRegistry([]),
      inboundHandlers: {},
    });
    expect(await worker.runOnce()).toMatchObject({
      status: "store_unavailable",
      code: "channel_store_unconfigured",
    });
  });
});

// Review follow-up (task_28f6bf75851f): an unknown earlier outcome may be repeated only
// through the CURRENTLY resolved adapter's idempotent delivery; stale dispatch markers never
// survive a return to pending; inbound handlers see one stable idempotency key.
describe("recovery is gated by the current adapter", () => {
  function keyedAdapter(
    outcomes: HandlerOutcome[],
    opts: { idempotent: boolean; kinds?: string[] },
  ): OutboundAdapter & { keys: string[] } {
    const keys: string[] = [];
    return {
      provider: "sim-ota",
      capabilities: {
        outboundKinds: new Set(opts.kinds ?? ["message.send"]),
        idempotentDelivery: opts.idempotent,
      },
      keys,
      deliver: async (_job, ctx) => {
        keys.push(ctx.idempotencyKey);
        return outcomes.shift() ?? { kind: "succeeded" };
      },
    };
  }

  function workerWith(
    ctx: ReturnType<typeof setup>,
    adapters: OutboundAdapter[],
    handlers: Record<string, InboundHandler> = {},
  ) {
    return createChannelWorker({
      workerId: `w-${Math.random()}`,
      repository: ctx.repository,
      clock: ctx.clock,
      random: () => 0.5,
      leaseMs: 30_000,
      providers: createStaticProviderRegistry(
        adapters.map((adapter) => ({ accountRef: "acct-1", adapter })),
      ),
      inboundHandlers: handlers,
    });
  }

  /** Worker A claims and starts dispatch, then dies; the lease expires. */
  async function crashAfterDispatch(ctx: ReturnType<typeof setup>) {
    const [claim] = expectOk(
      await ctx.repository.claim({
        workerId: "w-dead",
        now: ctx.clock.now(),
        leaseMs: 30_000,
        limit: 1,
      }),
    );
    expect(
      expectOk(
        await ctx.repository.startDispatch(claim!.job.id, claim!.leaseToken, ctx.clock.now()),
      ),
    ).toMatchObject({ status: "started" });
    ctx.clock.advance(30_000);
    return claim!;
  }

  /** Worker A claims (dispatch NOT started), then dies; the lease expires. */
  async function crashBeforeDispatch(ctx: ReturnType<typeof setup>) {
    const [claim] = expectOk(
      await ctx.repository.claim({
        workerId: "w-dead",
        now: ctx.clock.now(),
        leaseMs: 30_000,
        limit: 1,
      }),
    );
    ctx.clock.advance(30_000);
    return claim!;
  }

  const expectedKey = outboxDedupeKey("sim-ota", "acct-1", "msg-1");

  it("retries a recovered effect with the same key when the current adapter is idempotent", async () => {
    const ctx = setup();
    await ctx.service.enqueueOutbound(outbound({ retrySafety: "provider_idempotent" }));
    const claim = await crashAfterDispatch(ctx);
    expect(claim.job.dedupeKey).toBe(expectedKey);
    const current = keyedAdapter([], { idempotent: true });
    expect(await workerWith(ctx, [current]).runOnce()).toMatchObject({
      results: [{ result: "succeeded" }],
    });
    expect(current.keys).toEqual([expectedKey]);
    expect(ctx.repository.all()[0]).toMatchObject({ attempts: 2, priorOutcomeUnknown: false });
  });

  it("does not resend a recovered effect through a current non-idempotent adapter", async () => {
    const ctx = setup();
    await ctx.service.enqueueOutbound(outbound({ retrySafety: "provider_idempotent" }));
    await crashAfterDispatch(ctx);
    const current = keyedAdapter([], { idempotent: false });
    expect(await workerWith(ctx, [current]).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    expect(current.keys).toHaveLength(0);
    expect(ctx.repository.all()[0]).toMatchObject({
      state: "needs_reconciliation",
      attempts: 1,
      priorOutcomeUnknown: true,
    });
  });

  it("reconciles instead of parking a recovered effect whose provider is now unavailable", async () => {
    const ctx = setup();
    await ctx.service.enqueueOutbound(outbound({ retrySafety: "provider_idempotent" }));
    await crashAfterDispatch(ctx);
    expect(await workerWith(ctx, []).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    // Same for an adapter that no longer supports the kind.
    const ctx2 = setup();
    await ctx2.service.enqueueOutbound(outbound({ retrySafety: "provider_idempotent" }));
    await crashAfterDispatch(ctx2);
    const unsupported = keyedAdapter([], { idempotent: true, kinds: ["inventory.publish"] });
    expect(await workerWith(ctx2, [unsupported]).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    expect(unsupported.keys).toHaveLength(0);
    for (const c of [ctx, ctx2]) expect(c.repository.all()[0]!.state).toBe("needs_reconciliation");
  });

  it("keeps an unknown earlier outcome sticky across retries and adapter changes", async () => {
    const ctx = setup();
    await ctx.service.enqueueOutbound(outbound({ retrySafety: "provider_idempotent" }));
    const first = keyedAdapter([{ kind: "unknown", code: "provider_timeout" }], {
      idempotent: true,
    });
    expect(await workerWith(ctx, [first]).runOnce()).toMatchObject({
      results: [{ result: "retry_scheduled" }],
    });
    expect(ctx.repository.all()[0]).toMatchObject({ state: "pending", priorOutcomeUnknown: true });
    ctx.clock.advance(60_000);
    // A transient answer to the idempotent resend does not resolve the earlier unknown.
    const second = keyedAdapter([{ kind: "retryable", code: "rate_limited" }], {
      idempotent: true,
    });
    await workerWith(ctx, [second]).runOnce();
    expect(ctx.repository.all()[0]).toMatchObject({ state: "pending", priorOutcomeUnknown: true });
    ctx.clock.advance(60_000);
    // The account is now configured with a non-idempotent adapter: no resend, reconcile.
    const unsafe = keyedAdapter([], { idempotent: false });
    expect(await workerWith(ctx, [unsafe]).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    expect(unsafe.keys).toHaveLength(0);
    expect(ctx.repository.all()[0]!.lastError?.code).toBe("prior_outcome_unknown_unsafe_adapter");
    expect([...first.keys, ...second.keys]).toEqual([expectedKey, expectedKey]);
  });

  it("hands an unresolved unknown outcome to reconciliation when the budget runs out", async () => {
    const ctx = setup({ policy: { ...DEFAULT_RETRY_POLICY, maxAttempts: 2 } });
    await ctx.service.enqueueOutbound(
      outbound({ retrySafety: "provider_idempotent", maxAttempts: 2 }),
    );
    const remote = keyedAdapter(
      [
        { kind: "unknown", code: "provider_timeout" },
        { kind: "retryable", code: "rate_limited" },
      ],
      { idempotent: true },
    );
    await workerWith(ctx, [remote]).runOnce();
    ctx.clock.advance(60_000);
    expect(await workerWith(ctx, [remote]).runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
  });

  it("clears the dispatch marker on operator retry, so a crash before dispatch is not an effect", async () => {
    const ctx = setup();
    await ctx.service.enqueueOutbound(outbound({ retrySafety: "reconcile_first" }));
    const rejecting = keyedAdapter([{ kind: "terminal", code: "provider_rejected" }], {
      idempotent: false,
    });
    await workerWith(ctx, [rejecting]).runOnce();
    const failed = ctx.repository.all()[0]!;
    expect(failed).toMatchObject({ state: "failed" });
    expect(failed.dispatchStartedAt).not.toBeNull(); // evidence of the rejected attempt

    const retried = expectOk(
      await ctx.service.operatorRetry(actor(), failed.id, "datos corregidos"),
    );
    expect(retried.dispatchStartedAt).toBeNull();
    const recovered = await crashBeforeDispatch(ctx);
    expect(recovered.recoveredAfterDispatch).toBe(false);
    const current = keyedAdapter([], { idempotent: false });
    expect(await workerWith(ctx, [current]).runOnce()).toMatchObject({
      results: [{ result: "succeeded" }],
    });
    expect(current.keys).toEqual([expectedKey]);
  });

  it("clears the dispatch marker on provider resume after a post-dispatch park", async () => {
    const ctx = setup();
    await ctx.service.enqueueOutbound(outbound({ retrySafety: "reconcile_first" }));
    const parking = keyedAdapter(
      [{ kind: "provider_unavailable", code: "provider_unconfigured" }],
      {
        idempotent: false,
      },
    );
    await workerWith(ctx, [parking]).runOnce();
    expect(ctx.repository.all()[0]!.state).toBe("parked");
    expectOk(await ctx.service.resumeProvider(actor(), "sim-ota", "acct-1", "cuenta reactivada"));
    expect(ctx.repository.all()[0]!.dispatchStartedAt).toBeNull();
    expect((await crashBeforeDispatch(ctx)).recoveredAfterDispatch).toBe(false);
    const current = keyedAdapter([], { idempotent: false });
    expect(await workerWith(ctx, [current]).runOnce()).toMatchObject({
      results: [{ result: "succeeded" }],
    });
  });

  it("gives inbound handlers one stable idempotency key across retry and recovery", async () => {
    const ctx = setup();
    await ctx.service.ingestInbound(inbound());
    const seen: { key: string; attempt: number }[] = [];
    const outcomes: HandlerOutcome[] = [{ kind: "retryable", code: "db_busy" }];
    const handler: InboundHandler = async (_job, hctx) => {
      seen.push({ key: hctx.idempotencyKey, attempt: hctx.attempt });
      return outcomes.shift() ?? { kind: "succeeded" };
    };
    await workerWith(ctx, [], { "reservation.upsert": handler }).runOnce();
    ctx.clock.advance(60_000);
    await crashAfterDispatch(ctx); // attempt 2 dies mid-handler
    expect(await workerWith(ctx, [], { "reservation.upsert": handler }).runOnce()).toMatchObject({
      results: [{ result: "succeeded" }],
    });
    const key = inboxDedupeKey({
      provider: "sim-ota",
      accountRef: "acct-1",
      providerEventId: "evt-1",
    });
    expect(seen).toEqual([
      { key, attempt: 1 },
      { key, attempt: 3 },
    ]);
  });
});
