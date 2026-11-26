// P08 real-database checks for the payment collection/refund boundary, using ONLY the
// simulated test provider and fictional data. Webhooks are captured instead of being sent,
// then delivered explicitly so duplicate/reordered/forged deliveries can be exercised.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "@/contracts/dates";
import type { OperationResult } from "@/contracts/result";
import {
  createPostgresChannelRepository,
  createStaticProviderRegistry,
  type SqlPool,
} from "@/modules/channels";
import { createFinanceService } from "@/modules/finance";
import {
  applyEvidence,
  attemptStateByReference,
  completeCheckoutCreation,
  createPaymentService,
  createSimulatedProvider,
  loadAttempt,
  newEventId,
  PAYMENT_SIGNATURE_HEADER,
  PAYMENT_TIMESTAMP_HEADER,
  receivePaymentWebhook,
  signPaymentPayload,
  signSimulatedWebhook,
  verifyAttempt,
  verifyRefund,
  type PaymentConfig,
  type SimulatedFaults,
  type SimulatedWebhookBody,
} from "@/modules/payments";
import { createChannelWorker } from "@/workers/channel-worker";
import {
  adminDb,
  clearReservations,
  futureNight,
  newKey,
  signedIn,
  stay,
  TYPES,
  USERS,
} from "./helpers";

const db = adminDb();
const sql = db as unknown as SqlPool;
type Session = Awaited<ReturnType<typeof signedIn>>;
let reception: Session;
let owner: Session;

const SECRET = "integration-secret-".padEnd(48, "x");
const CONFIG: Extract<PaymentConfig, { state: "configured" }> = {
  state: "configured",
  provider: "simulado",
  mode: "test",
  accountRef: "demo-volcan-pagos-prueba",
  webhookSecret: SECRET,
  webhookUrl: "http://127.0.0.1:9/no-se-usa",
  checkoutTtlMinutes: 60,
};

let outbox: SimulatedWebhookBody[] = [];
function provider(faults: SimulatedFaults = {}) {
  return createSimulatedProvider({
    sql,
    config: CONFIG,
    faults,
    fetch: async (_url, init) => {
      outbox.push(JSON.parse(init.body) as SimulatedWebhookBody);
      return { status: 200 };
    },
  });
}

function ok<T>(result: OperationResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}

const pay = (s: Session) => createPaymentService(s.client, s.actor);
const fin = (s: Session) => createFinanceService(s.client, s.actor);

let offset = 0;
async function folio() {
  offset += 3;
  const arrival = futureNight(reception.actor, 200 + offset);
  const created = await reception.service.createReservation({
    idempotencyKey: newKey("pay-res"),
    source: "phone",
    guest: { fullName: "Huésped Ficticio Pagos", email: "pagos@example.test" },
    items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
  });
  if (created.status !== "ok") throw new Error(JSON.stringify(created));
  const reservationId = created.data.reservationId;
  const folioId = ok(
    await fin(reception).openFolio({
      idempotencyKey: newKey("open"),
      reservationId,
      currency: "USD",
    }),
  ).folioId;
  return { reservationId, folioId };
}

async function link(folioId: string, amountMinor = "30000", faults: SimulatedFaults = {}) {
  const created = ok(
    await pay(reception).createAttempt({
      idempotencyKey: newKey("attempt"),
      folioId,
      amountMinor,
      currency: "USD",
      description: "Depósito ficticio",
      provider: "simulado",
      accountRef: CONFIG.accountRef,
      mode: "test",
    }),
  );
  expect(created.state).toBe("creating");
  const attempt = (await loadAttempt(sql, created.attemptId, reception.actor.property.id))!;
  const p = provider(faults);
  const applied = await completeCheckoutCreation(sql, p, attempt);
  expect(applied.status).toBe("ok");
  return { attemptId: created.attemptId, provider: p };
}

async function attempt(id: string) {
  return (await loadAttempt(sql, id, reception.actor.property.id))!;
}

function headersOf(record: Record<string, string>) {
  return { get: (name: string) => record[name.toLowerCase()] ?? null };
}

async function deliver(body: SimulatedWebhookBody, secret = SECRET, now = new Date()) {
  const signed = signSimulatedWebhook(secret, body, now);
  return receivePaymentWebhook({
    adapter: provider(),
    sql,
    rawBody: signed.body,
    headers: headersOf(signed.headers),
    now: new Date(),
  });
}

async function processorEntries(folioId: string) {
  const { rows } = await db.query<{ kind: string; amount_minor: string; source_reference: string }>(
    `select kind, amount_minor::text, source_reference from public.financial_entries
      where folio_id = $1 and source = 'processor' order by occurred_at`,
    [folioId],
  );
  return rows;
}
async function balance(folioId: string) {
  const { rows } = await db.query<{ b: string }>(
    "select coalesce(sum(amount_minor),0)::text as b from public.financial_entries where folio_id = $1",
    [folioId],
  );
  return rows[0]!.b;
}

async function workerPass(p = provider()) {
  return createChannelWorker({
    workerId: `p08-${crypto.randomUUID()}`,
    repository: createPostgresChannelRepository(sql),
    providers: createStaticProviderRegistry([
      { accountRef: CONFIG.accountRef, adapter: p.refundAdapter },
    ]),
    inboundHandlers: {},
  }).runOnce();
}

beforeAll(async () => {
  reception = await signedIn(USERS.reception);
  owner = await signedIn(USERS.owner);
});
beforeEach(async () => {
  outbox = [];
  await clearReservations(db);
  await db.query(`truncate public.payment_events, public.payment_refunds, public.payment_attempts,
    public.payment_requests, public.payment_test_refunds, public.payment_test_checkouts,
    public.channel_jobs, public.finance_requests restart identity cascade`);
});
afterAll(async () => {
  await db.end();
});

describe("verified collection", () => {
  it("posts exactly one processor payment from a signed webhook, even when redelivered", async () => {
    const { folioId, reservationId } = await folio();
    await fin(reception).postEntry({
      idempotencyKey: newKey("charge"),
      folioId,
      kind: "charge",
      amountMinor: "60000",
      currency: "USD",
      description: "Hospedaje ficticio",
      reason: "Prueba P08",
    });
    const { attemptId, provider: p } = await link(folioId);
    const a = await attempt(attemptId);
    expect(a.state).toBe("open");
    expect(a.checkoutUrl).toMatch(/^\/pago\/simulado\/simcs_/);

    expect(await p.completeHostedCheckout(a.checkoutReference!, "approve")).toMatchObject({
      status: "done",
      delivered: true,
    });
    const [event] = outbox;
    const first = await deliver(event!);
    expect(first).toMatchObject({ status: 200, body: { code: "applied" } });
    const again = await deliver(event!);
    expect(again).toMatchObject({
      status: 200,
      body: { code: "duplicate_ignored", replayed: true },
    });
    // Same payment under a different event id (provider resend) and via verification.
    const resent = await deliver({ ...event!, id: newEventId() });
    expect(resent.body.code).toBe("duplicate_payment");
    expect(await verifyAttempt(sql, p, await attempt(attemptId), owner.actor.userId)).toMatchObject(
      {
        status: "ok",
        applied: 0,
      },
    );

    const entries = await processorEntries(folioId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "payment", amount_minor: "-30000" });
    expect(await balance(folioId)).toBe("30000");
    expect((await attempt(attemptId)).state).toBe("paid");
    // Visible through the finance read interface as processor-sourced, distinct from manual.
    const view = ok(await fin(reception).getReservationFinance(reservationId));
    const posted = view.folios[0]!.entries.filter((e) => e.kind === "payment");
    expect(posted.map((e) => e.source)).toEqual(["processor"]);
  });

  it("handles reordered events: late expiry/decline after success is ignored, late success still posts", async () => {
    const { folioId } = await folio();
    const { attemptId, provider: p } = await link(folioId);
    const ref = (await attempt(attemptId)).checkoutReference!;
    await p.completeHostedCheckout(ref, "approve");
    const success = outbox[0]!;
    // Expiry and decline notifications that were generated earlier arrive AFTER the success.
    expect((await deliver(success)).body.code).toBe("applied");
    expect(
      (
        await deliver({
          id: newEventId(),
          type: "checkout.expired",
          data: { checkout_reference: ref },
        })
      ).body.code,
    ).toBe("stale_ignored");
    expect(
      (
        await deliver({
          id: newEventId(),
          type: "payment.failed",
          data: { checkout_reference: ref, code: "card_declined" },
        })
      ).body.code,
    ).toBe("stale_ignored");
    expect((await attempt(attemptId)).state).toBe("paid");

    // Second attempt: expiry first, then a delayed success -> money moved, so it posts.
    const second = await link(folioId, "5000");
    const ref2 = (await attempt(second.attemptId)).checkoutReference!;
    expect(
      (
        await deliver({
          id: newEventId(),
          type: "checkout.expired",
          data: { checkout_reference: ref2 },
        })
      ).body.code,
    ).toBe("applied");
    expect((await attempt(second.attemptId)).state).toBe("expired");
    const late = await deliver({
      id: newEventId(),
      type: "payment.succeeded",
      data: {
        checkout_reference: ref2,
        payment_reference: `simpay_${"a".repeat(32)}`,
        amount_minor: "5000",
        currency: "USD",
      },
    });
    expect(late.body.code).toBe("applied");
    expect((await attempt(second.attemptId)).state).toBe("paid");
    expect(await processorEntries(folioId)).toHaveLength(2);
  });

  it("partial amounts post what was verified and mark the attempt partially paid", async () => {
    const { folioId } = await folio();
    const { attemptId, provider: p } = await link(folioId, "30000");
    await p.completeHostedCheckout((await attempt(attemptId)).checkoutReference!, "approve", {
      amountMinor: "10000",
    });
    expect((await deliver(outbox[0]!)).body.code).toBe("applied");
    const a = await attempt(attemptId);
    expect(a.state).toBe("partially_paid");
    expect(a.paidMinor).toBe("10000");
    expect(await balance(folioId)).toBe("-10000");
  });

  it("a declined payment and an abandoned (expired) link post nothing", async () => {
    const { folioId } = await folio();
    const { attemptId, provider: p } = await link(folioId);
    const ref = (await attempt(attemptId)).checkoutReference!;
    await p.completeHostedCheckout(ref, "decline");
    expect((await deliver(outbox[0]!)).body.code).toBe("applied");
    expect((await attempt(attemptId)).state).toBe("declined");
    // Abandoned: no further event. Reconciliation asks the provider, which reports expiry.
    await p.expireCheckout(ref);
    expect(await verifyAttempt(sql, p, await attempt(attemptId), null)).toMatchObject({
      status: "ok",
      state: "expired",
    });
    expect(await processorEntries(folioId)).toHaveLength(0);
  });
});

describe("authentication and redirects", () => {
  it("rejects forged, unsigned and replayed-old webhooks before storing anything", async () => {
    const { folioId } = await folio();
    const { attemptId, provider: p } = await link(folioId);
    await p.completeHostedCheckout((await attempt(attemptId)).checkoutReference!, "approve");
    const body = outbox[0]!;
    expect(await deliver(body, "forged-secret".padEnd(40, "z"))).toMatchObject({
      status: 401,
      body: { code: "signature_invalid" },
    });
    const old = new Date(Date.now() - 10 * 60 * 1000);
    expect(await deliver(body, SECRET, old)).toMatchObject({
      status: 401,
      body: { code: "timestamp_expired" },
    });
    const raw = JSON.stringify(body);
    expect(
      await receivePaymentWebhook({
        adapter: provider(),
        sql,
        rawBody: raw,
        headers: headersOf({}),
        now: new Date(),
      }),
    ).toMatchObject({ status: 401, body: { code: "signature_missing" } });
    // A valid signature over a different body does not verify the tampered amount.
    const ts = String(Math.floor(Date.now() / 1000));
    const tampered = raw.replace('"amount_minor":"30000"', '"amount_minor":"99999"');
    expect(
      await receivePaymentWebhook({
        adapter: provider(),
        sql,
        rawBody: tampered,
        headers: headersOf({
          [PAYMENT_TIMESTAMP_HEADER]: ts,
          [PAYMENT_SIGNATURE_HEADER]: signPaymentPayload(SECRET, ts, raw),
        }),
        now: new Date(),
      }),
    ).toMatchObject({ status: 401 });
    // Unconfigured payments refuse everything.
    expect(
      await receivePaymentWebhook({
        adapter: null,
        sql: null,
        rawBody: raw,
        headers: headersOf({}),
        now: new Date(),
      }),
    ).toMatchObject({ status: 503, body: { code: "payments_unconfigured" } });
    const { rows } = await db.query(
      "select count(*)::int as n from public.payment_events where event_type = 'payment.succeeded'",
    );
    expect(rows[0]).toEqual({ n: 0 });
    expect(await processorEntries(folioId)).toHaveLength(0);
  });

  it("a redirect-only completion never posts; only verification reconciles it", async () => {
    const { folioId } = await folio();
    const { attemptId } = await link(folioId);
    const ref = (await attempt(attemptId)).checkoutReference!;
    // The guest completes the hosted page but the webhook never arrives.
    const silent = provider({ suppressWebhooks: true });
    expect(await silent.completeHostedCheckout(ref, "approve")).toMatchObject({ delivered: false });
    // The return page reads the state only: still open, nothing posted.
    expect(await attemptStateByReference(sql, "simulado", ref)).toMatchObject({ state: "open" });
    expect(await processorEntries(folioId)).toHaveLength(0);
    // Server-side verification call is authenticated evidence: posts once.
    expect(
      await verifyAttempt(sql, silent, await attempt(attemptId), owner.actor.userId),
    ).toMatchObject({
      status: "ok",
      state: "paid",
      applied: 1,
    });
    await verifyAttempt(sql, silent, await attempt(attemptId), owner.actor.userId);
    expect(await processorEntries(folioId)).toHaveLength(1);
  });

  it("never stores card-like data from a provider payload", async () => {
    const { folioId } = await folio();
    const { attemptId, provider: p } = await link(folioId);
    await p.completeHostedCheckout((await attempt(attemptId)).checkoutReference!, "approve");
    const body = outbox[0]! as SimulatedWebhookBody & { data: Record<string, unknown> };
    const withCard = {
      ...body,
      data: { ...body.data, card_number: "4242424242424242", cvc: "123" },
    };
    expect((await deliver(withCard as SimulatedWebhookBody)).body.code).toBe("applied");
    const { rows } = await db.query(
      `select count(*)::int as n from (
         select to_jsonb(e)::text as t from public.payment_events e
         union all select to_jsonb(a)::text from public.payment_attempts a
         union all select to_jsonb(f)::text from public.financial_entries f
         union all select to_jsonb(au)::text from public.audit_events au) x
        where t like '%4242424242424242%' or t like '%cvc%'`,
    );
    expect(rows[0]).toEqual({ n: 0 });
  });
});

describe("currency and configuration", () => {
  it("rejects a currency mismatch at link creation and in provider evidence", async () => {
    const { folioId } = await folio();
    const mismatch = await pay(reception).createAttempt({
      idempotencyKey: newKey("attempt"),
      folioId,
      amountMinor: "1000",
      currency: "CRC",
      description: "Moneda equivocada",
      provider: "simulado",
      accountRef: CONFIG.accountRef,
      mode: "test",
    });
    expect(mismatch).toMatchObject({ status: "validation", code: "currency_mismatch" });

    const { attemptId } = await link(folioId);
    const ref = (await attempt(attemptId)).checkoutReference!;
    const result = await deliver({
      id: newEventId(),
      type: "payment.succeeded",
      data: {
        checkout_reference: ref,
        payment_reference: `simpay_${"b".repeat(32)}`,
        amount_minor: "30000",
        currency: "CRC",
      },
    });
    expect(result.body.code).toBe("currency_mismatch");
    expect((await attempt(attemptId)).state).toBe("needs_review");
    expect(await processorEntries(folioId)).toHaveLength(0);
  });

  it("records an explicit pending attempt when no processor is configured", async () => {
    const { folioId } = await folio();
    const created = ok(
      await pay(reception).createAttempt({
        idempotencyKey: newKey("attempt"),
        folioId,
        amountMinor: "1000",
        currency: "USD",
        description: "Sin procesador",
        provider: "ninguno",
        accountRef: "sin-configurar",
        mode: "unconfigured",
      }),
    );
    expect(created.state).toBe("unconfigured");
    // Evidence can never settle an unconfigured attempt.
    expect(
      await applyEvidence(sql, "ninguno", {
        eventId: "forged-1",
        type: "payment.succeeded",
        evidence: "webhook",
        attemptId: created.attemptId,
        paymentReference: "x",
        amountMinor: "1000",
        currency: "USD",
      }),
    ).toMatchObject({ status: "unknown_reference" });
  });

  it("staff cannot call the evidence function directly", async () => {
    const { error } = await reception.client.rpc("payments_apply_evidence" as never, {} as never);
    expect(error).not.toBeNull();
    const { data } = await reception.client.from("payment_test_checkouts" as never).select("*");
    expect(data ?? []).toEqual([]);
  });
});

describe("refunds", () => {
  async function paidAttempt() {
    const { folioId } = await folio();
    const { attemptId, provider: p } = await link(folioId);
    await p.completeHostedCheckout((await attempt(attemptId)).checkoutReference!, "approve");
    await deliver(outbox[0]!);
    outbox = [];
    return { folioId, attemptId };
  }

  it("requires finance.refund and posts the refund only on provider evidence, once", async () => {
    const { folioId, attemptId } = await paidAttempt();
    const denied = await pay(reception).requestRefund({
      idempotencyKey: newKey("refund"),
      attemptId,
      amountMinor: "10000",
      reason: "Cancelación ficticia",
    });
    expect(denied).toMatchObject({ status: "denied", code: "permission_denied" });
    expect(
      await pay(owner).requestRefund({
        idempotencyKey: newKey("refund"),
        attemptId,
        amountMinor: "40000",
        reason: "Demasiado",
      }),
    ).toMatchObject({ status: "validation", code: "refund_exceeds_paid" });

    const requested = ok(
      await pay(owner).requestRefund({
        idempotencyKey: newKey("refund"),
        attemptId,
        amountMinor: "10000",
        reason: "Cancelación ficticia",
      }),
    );
    expect(requested.state).toBe("requested");
    const { rows: jobs } = await db.query(
      "select kind, state, retry_safety from public.channel_jobs",
    );
    expect(jobs).toEqual([
      { kind: "payment.refund", state: "pending", retry_safety: "provider_idempotent" },
    ]);
    expect((await processorEntries(folioId)).filter((e) => e.kind === "refund")).toHaveLength(0);

    // Worker delivers the request; the provider accepts -> submitted, still not posted.
    expect(await workerPass()).toMatchObject({ claimed: 1, results: [{ result: "succeeded" }] });
    const state = async () =>
      (
        await db.query<{ state: string }>("select state from public.payment_refunds where id=$1", [
          requested.refundId,
        ])
      ).rows[0]!.state;
    expect(await state()).toBe("submitted");
    expect((await processorEntries(folioId)).filter((e) => e.kind === "refund")).toHaveLength(0);

    // Provider evidence (signed webhook) posts the refund; redelivery does not repeat it.
    const refundEvent = outbox.find((b) => b.type === "refund.succeeded")!;
    expect((await deliver(refundEvent)).body.code).toBe("applied");
    expect((await deliver(refundEvent)).body.code).toBe("duplicate_ignored");
    expect(
      await verifyRefund(sql, provider(), requested.refundId, owner.actor.userId),
    ).toMatchObject({
      status: "ok",
      state: "succeeded",
      applied: false,
    });
    expect(await state()).toBe("succeeded");
    const refunds = (await processorEntries(folioId)).filter((e) => e.kind === "refund");
    expect(refunds).toEqual([expect.objectContaining({ amount_minor: "10000" })]);
    expect(await balance(folioId)).toBe("-20000");
  });

  it("an unconfigured refund provider parks the request as pending, posting nothing", async () => {
    const { folioId, attemptId } = await paidAttempt();
    const requested = ok(
      await pay(owner).requestRefund({
        idempotencyKey: newKey("refund"),
        attemptId,
        amountMinor: "5000",
        reason: "Sin procesador",
      }),
    );
    const parked = await createChannelWorker({
      workerId: "p08-unconfigured",
      repository: createPostgresChannelRepository(sql),
      providers: createStaticProviderRegistry([]),
      inboundHandlers: {},
    }).runOnce();
    expect(parked).toMatchObject({ claimed: 1 });
    const { rows } = await db.query("select state from public.payment_refunds where id=$1", [
      requested.refundId,
    ]);
    expect(rows[0]).toEqual({ state: "unconfigured" });
    expect((await processorEntries(folioId)).filter((e) => e.kind === "refund")).toHaveLength(0);
  });
});

describe("timeouts lead to reconciliation, never to assumptions", () => {
  it("checkout creation timeout -> unknown -> verification finds the checkout", async () => {
    const { folioId } = await folio();
    const { attemptId, provider: p } = await link(folioId, "30000", { createTimeout: true });
    const a = await attempt(attemptId);
    expect(a.state).toBe("unknown");
    expect(a.checkoutReference).toBeNull();
    expect(await verifyAttempt(sql, p, a, owner.actor.userId)).toMatchObject({
      status: "ok",
      state: "open",
    });
    expect((await attempt(attemptId)).checkoutReference).toMatch(/^simcs_/);
    expect(await processorEntries(folioId)).toHaveLength(0);
  });

  it("refund timeout -> needs reconciliation -> verification posts once", async () => {
    const { folioId } = await folio();
    const { attemptId, provider: p } = await link(folioId);
    await p.completeHostedCheckout((await attempt(attemptId)).checkoutReference!, "approve");
    await deliver(outbox[0]!);
    outbox = [];
    const requested = ok(
      await pay(owner).requestRefund({
        idempotencyKey: newKey("refund"),
        attemptId,
        amountMinor: "30000",
        reason: "Tiempo agotado",
      }),
    );
    const timed = provider({ refundTimeout: true });
    const summary = await workerPass(timed);
    expect(summary).toMatchObject({ claimed: 1 });
    const job = (
      await db.query<{ state: string; prior_outcome_unknown: boolean }>(
        "select state, prior_outcome_unknown from public.channel_jobs",
      )
    ).rows[0]!;
    // Provider-idempotent request: P13 may resend with the same key, but the outcome is unknown.
    expect(job).toMatchObject({ prior_outcome_unknown: true });
    expect(["pending", "needs_reconciliation"]).toContain(job.state);
    const refundState = async () =>
      (
        await db.query<{ state: string }>("select state from public.payment_refunds where id=$1", [
          requested.refundId,
        ])
      ).rows[0]!.state;
    expect(await refundState()).toBe("unknown");
    expect((await processorEntries(folioId)).filter((e) => e.kind === "refund")).toHaveLength(0);
    // Reconciliation by server-side lookup with our request key.
    expect(await verifyRefund(sql, timed, requested.refundId, owner.actor.userId)).toMatchObject({
      status: "ok",
      state: "succeeded",
      applied: true,
    });
    await verifyRefund(sql, timed, requested.refundId, owner.actor.userId);
    // A later idempotent resend is deduplicated by the provider and changes nothing.
    await db.query("update public.channel_jobs set available_at = now()");
    await workerPass();
    expect(await refundState()).toBe("succeeded");
    expect((await processorEntries(folioId)).filter((e) => e.kind === "refund")).toHaveLength(1);
    expect(await balance(folioId)).toBe("0");
  });
});
