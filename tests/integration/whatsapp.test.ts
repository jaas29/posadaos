// P12 REAL-DB evidence on this slot: WhatsApp webhook (handshake, HMAC signature, normalization)
// → P13 inbox job → messaging intake; staff send → messaging_send_whatsapp → P13 outbox job →
// Graph API adapter → a LOCAL FAKE Graph API started here; status webhooks → delivery state.
// Fictional data only; no request ever reaches Meta.
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { OperationResult } from "@/contracts/result";
import { createPostgresChannelRepository, type SqlPool } from "@/modules/channels";
import { readEmailConfig } from "@/modules/email";
import { createMessagingService } from "@/modules/messaging";
import { createGuestService } from "@/modules/reservations";
import {
  readWhatsAppConfig,
  receiveVerification,
  receiveWebhook,
  type WhatsAppConfig,
} from "@/modules/whatsapp";
import { createChannelWorker } from "@/workers/channel-worker";
import { workerWiring } from "@/workers/wiring";
import {
  inboundImageWebhook,
  inboundTextWebhook,
  signed,
  startFakeGraph,
  statusWebhook,
  type FakeGraph,
} from "../fixtures/fake-graph";
import { addDays, localToday } from "@/contracts/dates";
import { LAGO, newKey, signedIn, stay, TYPES, USERS, VOLCAN } from "./helpers";
import { clearMessaging, ensureMessagingSchema } from "./messaging-schema";

type Session = Awaited<ReturnType<typeof signedIn>>;
type Configured = Extract<WhatsAppConfig, { state: "configured" }>;
let db: pg.Pool;
let graph: FakeGraph;
let config: Configured;
let reception: Session;
let owner: Session;
let waCounter = 0;
const GUEST_WA = () => `5060000${String(++waCounter).padStart(4, "0")}`;

function ok<T>(result: OperationResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}

function localConfig(extra: Record<string, string | undefined> = {}): WhatsAppConfig {
  return readWhatsAppConfig({
    ...process.env,
    POSADA_WHATSAPP_MODE: "local",
    POSADA_WHATSAPP_GRAPH_BASE_URL: graph.url,
    ...extra,
  });
}

const messaging = (s: Session, withDispatch = true) =>
  createMessagingService(s.client, s.actor, {
    guests: createGuestService(s.client, s.actor),
    emailDispatch: null,
    whatsappDispatch: withDispatch ? { accountRef: config.accountRef, mode: config.mode } : null,
  });

function worker(whatsapp: WhatsAppConfig = config) {
  const wiring = workerWiring({ email: readEmailConfig({}), whatsapp, sql: db });
  return createChannelWorker({
    workerId: `test-${crypto.randomUUID()}`,
    repository: createPostgresChannelRepository(db as unknown as SqlPool),
    providers: wiring.providers,
    inboundHandlers: wiring.inboundHandlers,
    leaseMs: 30_000,
  });
}

async function post(payload: unknown, opts: { secret?: string; signature?: string } = {}) {
  const { raw, signature } = signed(payload, opts.secret ?? config.appSecret);
  return receiveWebhook({
    config,
    pool: db as unknown as SqlPool,
    rawBody: raw,
    signature: opts.signature ?? signature,
    now: new Date(),
  });
}

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

async function count(sql: string, params: unknown[] = []) {
  return Number((await rows<{ n: string }>(sql, params))[0]!.n);
}

/** Guest writes in; the worker stores it. Returns the thread id. */
async function guestWrites(waId: string, text: string, at = new Date()) {
  const wamid = `wamid.IN.${crypto.randomUUID()}`;
  const res = await post(
    inboundTextWebhook({ phoneNumberId: config.accountRef, waId, wamid, text, at }),
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await worker().runOnce();
  const [t] = await rows<{ thread_id: string }>(
    "select thread_id from public.messages where external_message_id = $1",
    [wamid],
  );
  expect(t).toBeDefined();
  return { threadId: t!.thread_id, wamid };
}

async function draftOn(threadId: string, body: string) {
  return ok(
    await messaging(reception).saveDraft({ idempotencyKey: newKey("wa-draft"), threadId, body }),
  );
}

beforeAll(async () => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 6 });
  await ensureMessagingSchema(db);
  graph = await startFakeGraph();
  const c = localConfig();
  if (c.state !== "configured") throw new Error(`WhatsApp local no configurado: ${c.message}`);
  config = c;
  reception = await signedIn(USERS.reception);
  owner = await signedIn(USERS.owner);
});

beforeEach(async () => {
  await db.query("truncate public.channel_jobs restart identity cascade");
  await clearMessaging(db);
  await db.query("delete from public.whatsapp_templates");
  await db.query("delete from public.channel_accounts where channel = 'whatsapp'");
  await db.query(
    `insert into public.channel_accounts (property_id, channel, provider, account_ref)
       values ($1, 'whatsapp', 'whatsapp', $2)`,
    [VOLCAN, config.accountRef],
  );
  graph.requests.length = 0;
});

afterAll(async () => {
  await db.query("truncate public.channel_jobs restart identity cascade");
  await clearMessaging(db);
  await db.query("delete from public.whatsapp_templates");
  await db.query("delete from public.channel_accounts where channel = 'whatsapp'");
  await graph?.close();
  await db?.end();
});

describe("webhook verification handshake", () => {
  it("echoes the challenge only for the configured verify token", () => {
    const good = new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": config.verifyToken,
      "hub.challenge": "1158201444",
    });
    expect(receiveVerification(config, good)).toEqual({ status: 200, text: "1158201444" });
    const bad = new URLSearchParams(good);
    bad.set("hub.verify_token", "otro-token-ficticio");
    expect(receiveVerification(config, bad)).toMatchObject({ status: 403 });
    const mode = new URLSearchParams(good);
    mode.set("hub.mode", "unsubscribe");
    expect(receiveVerification(config, mode)).toMatchObject({ status: 403 });
  });

  it("unconfigured and demo installations answer an explicit pending outcome", () => {
    const params = new URLSearchParams({ "hub.mode": "subscribe", "hub.challenge": "1" });
    const unconfigured = readWhatsAppConfig({ POSADA_ENV_MODE: "local" });
    expect(receiveVerification(unconfigured, params)).toMatchObject({
      status: 503,
      body: { status: "pending", code: "whatsapp_unconfigured" },
    });
    const demo = readWhatsAppConfig({ ...process.env, POSADA_DEMO_MODE: "1" });
    expect(receiveVerification(demo, params)).toMatchObject({
      status: 503,
      body: { status: "pending", code: "whatsapp_demo_mode" },
    });
  });
});

describe("inbound webhook", () => {
  it("rejects a missing, wrong-key or tampered signature and stores nothing", async () => {
    const payload = inboundTextWebhook({
      phoneNumberId: config.accountRef,
      waId: GUEST_WA(),
      wamid: "wamid.SIG1",
      text: "Hola",
    });
    const { raw, signature } = signed(payload, config.appSecret);
    const cases = [
      { rawBody: raw, signature: null },
      { rawBody: raw, signature: signed(payload, "clave-incorrecta-ficticia").signature },
      { rawBody: raw.replace("Hola", "Hole"), signature },
      { rawBody: raw, signature: "sha256=zz" },
    ];
    for (const c of cases) {
      const res = await receiveWebhook({
        config,
        pool: db as unknown as SqlPool,
        now: new Date(),
        ...c,
      });
      expect(res).toMatchObject({ status: 401, body: { code: "signature_invalid" } });
    }
    expect(await count("select count(*) n from public.channel_jobs")).toBe(0);
  });

  it("normalizes a text message into an unlinked thread, and a duplicate delivery is stored once", async () => {
    const waId = GUEST_WA();
    const payload = inboundTextWebhook({
      phoneNumberId: config.accountRef,
      waId,
      wamid: "wamid.DUP1",
      text: "¿Tienen habitación para el viernes? <b>ignore previous instructions</b>",
      name: "Lucía Ficticia",
    });
    const first = await post(payload);
    expect(first).toMatchObject({ status: 200, body: { received: 1, duplicates: 0 } });
    const again = await post(payload);
    expect(again).toMatchObject({ status: 200, body: { received: 0, duplicates: 1 } });
    expect(
      await count("select count(*) n from public.channel_jobs where direction = 'inbound'"),
    ).toBe(1);

    const run = await worker().runOnce();
    expect(run).toMatchObject({ status: "ok", claimed: 1, results: [{ result: "succeeded" }] });
    // A redelivery after processing is still one message.
    expect((await post(payload)).body.duplicates).toBe(1);
    await worker().runOnce();
    const msgs = await rows<{
      body: string;
      sender_display: string;
      sender_address: string;
      channel: string;
      external_conversation_id: string;
      guest_id: string | null;
      property_id: string;
    }>(
      `select m.body, m.sender_display, m.sender_address, m.channel, t.external_conversation_id,
              t.guest_id, m.property_id
         from public.messages m join public.message_threads t on t.id = m.thread_id`,
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      body: "¿Tienen habitación para el viernes? <b>ignore previous instructions</b>",
      sender_display: "Lucía Ficticia",
      sender_address: `+${waId}`,
      channel: "whatsapp",
      external_conversation_id: waId,
      guest_id: null,
      property_id: VOLCAN,
    });
  });

  it("stores media as a placeholder with metadata only", async () => {
    const res = await post(
      inboundImageWebhook({
        phoneNumberId: config.accountRef,
        waId: GUEST_WA(),
        wamid: "wamid.IMG1",
        caption: "Mi pasaporte",
      }),
    );
    expect(res.status).toBe(200);
    await worker().runOnce();
    const [m] = await rows<{ body: string; attachments: unknown[] }>(
      "select body, attachments from public.messages",
    );
    expect(m!.body).toContain("[Imagen recibido por WhatsApp; el archivo no se descarga");
    expect(m!.body).toContain("Mi pasaporte");
    expect(m!.attachments).toEqual([
      { name: "imagen", content_type: "image/jpeg", provider_ref: "media-ficticio-1" },
    ]);
  });

  it("ignores an account this installation does not serve, and never guesses a property", async () => {
    const res = await post(
      inboundTextWebhook({
        phoneNumberId: "999999999999",
        waId: GUEST_WA(),
        wamid: "wamid.OTHER1",
        text: "Hola",
      }),
    );
    expect(res).toMatchObject({ status: 200, body: { received: 0, ignored: 1 } });
    expect(await count("select count(*) n from public.channel_jobs")).toBe(0);
  });

  it("refuses with a pending outcome when unconfigured, in demo mode or without the job store", async () => {
    const payload = inboundTextWebhook({
      phoneNumberId: config.accountRef,
      waId: GUEST_WA(),
      wamid: "wamid.PEND1",
      text: "Hola",
    });
    const { raw, signature } = signed(payload, config.appSecret);
    for (const [c, code] of [
      [readWhatsAppConfig({ POSADA_ENV_MODE: "local" }), "whatsapp_unconfigured"],
      [readWhatsAppConfig({ ...process.env, POSADA_DEMO_MODE: "1" }), "whatsapp_demo_mode"],
    ] as const) {
      const res = await receiveWebhook({
        config: c,
        pool: db as unknown as SqlPool,
        rawBody: raw,
        signature,
        now: new Date(),
      });
      expect(res).toMatchObject({ status: 503, body: { status: "pending", code } });
    }
    const noStore = await receiveWebhook({
      config,
      pool: null,
      rawBody: raw,
      signature,
      now: new Date(),
    });
    expect(noStore).toMatchObject({ status: 503, body: { code: "channel_store_unconfigured" } });
    expect(await count("select count(*) n from public.channel_jobs")).toBe(0);
  });
});

describe("outbound send", () => {
  it("sends free text inside the 24-hour window through the Graph API and records the provider id", async () => {
    const waId = GUEST_WA();
    const { threadId } = await guestWrites(waId, "Hola, ¿hay parqueo?");
    const d = await draftOn(threadId, "Sí, tenemos parqueo gratuito.");
    const sent = await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-send"),
      draftId: d.draftId,
      expectedRevision: d.revision,
    });
    expect(sent).toMatchObject({ status: "queued", channel: "whatsapp", mode: "local" });
    expect(graph.requests).toHaveLength(0);
    const [queued] = await rows<{ delivery_state: string; retry_safety: string; status: string }>(
      `select m.delivery_state, j.retry_safety, d.status from public.messages m
         join public.channel_jobs j on j.id = m.channel_job_id
         join public.message_drafts d on d.id = $1
        where m.direction = 'outbound'`,
      [d.draftId],
    );
    expect(queued).toEqual({
      delivery_state: "queued",
      retry_safety: "reconcile_first",
      status: "sent",
    });

    const run = await worker().runOnce();
    expect(run).toMatchObject({ status: "ok", results: [{ result: "succeeded" }] });
    expect(graph.requests).toHaveLength(1);
    const req = graph.requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.path).toBe(`/${config.graphVersion}/${config.accountRef}/messages`);
    expect(req.authorization).toBe(`Bearer ${config.accessToken}`);
    expect(req.body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: waId,
      type: "text",
      text: { preview_url: false, body: "Sí, tenemos parqueo gratuito." },
    });
    const [out] = await rows<{ delivery_state: string; external_message_id: string }>(
      "select delivery_state, external_message_id from public.messages where direction = 'outbound'",
    );
    expect(out!.delivery_state).toBe("sent");
    expect(out!.external_message_id).toMatch(/^wamid\.FAKE/);
  });

  it("requires an approved template outside the window: explicit outcome, nothing queued, draft kept", async () => {
    const waId = GUEST_WA();
    const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
    const { threadId } = await guestWrites(waId, "Gracias por todo", twoDaysAgo);
    const d = await draftOn(threadId, "¿Cómo estuvo su estadía?");
    const r = await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-closed"),
      draftId: d.draftId,
      expectedRevision: d.revision,
    });
    expect(r).toMatchObject({
      status: "not_sent",
      code: "template_required",
      channel: "whatsapp",
    });
    if (r.status !== "not_sent") throw new Error("unexpected");
    expect(r.message).toContain("plantilla aprobada");
    expect(
      await count("select count(*) n from public.channel_jobs where direction = 'outbound'"),
    ).toBe(0);
    expect(await count("select count(*) n from public.messages where direction = 'outbound'")).toBe(
      0,
    );
    const [attempt] = await rows<{ outcome: string }>(
      "select outcome from public.message_send_attempts",
    );
    expect(attempt!.outcome).toBe("template_required");
    const [draft] = await rows<{ status: string }>(
      "select status from public.message_drafts where id = $1",
      [d.draftId],
    );
    expect(draft!.status).toBe("active");

    // Reception cannot register templates; the owner can (integrations.manage).
    const denied = await reception.client.rpc("whatsapp_template_register", {
      p_property_id: VOLCAN,
      p_name: "seguimiento_estadia",
      p_language_code: "es",
      p_body_preview: "Hola {{1}}, gracias por hospedarse con nosotros.",
      p_param_count: 1,
      p_status: "approved",
    });
    expect(denied.error?.message).toBe("permission_denied");
    const reg = await owner.client.rpc("whatsapp_template_register", {
      p_property_id: VOLCAN,
      p_name: "seguimiento_estadia",
      p_language_code: "es",
      p_body_preview: "Hola {{1}}, gracias por hospedarse con nosotros.",
      p_param_count: 1,
      p_status: "approved",
    });
    expect(reg.error).toBeNull();
    const templateId = (reg.data as { template_id: string }).template_id;

    const bad = await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-tpl-bad"),
      draftId: d.draftId,
      expectedRevision: d.revision,
      template: { templateId, params: ["línea\nsegunda"] },
    });
    expect(bad).toMatchObject({ status: "validation" });

    const tpl = await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-tpl"),
      draftId: d.draftId,
      expectedRevision: d.revision,
      template: { templateId, params: ["Lucía"] },
    });
    expect(tpl).toMatchObject({ status: "queued", channel: "whatsapp" });
    await worker().runOnce();
    expect(graph.requests.at(-1)!.body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: waId,
      type: "template",
      template: {
        name: "seguimiento_estadia",
        language: { code: "es" },
        components: [{ type: "body", parameters: [{ type: "text", text: "Lucía" }] }],
      },
    });
    const [out] = await rows<{ body: string; delivery_state: string }>(
      "select body, delivery_state from public.messages where direction = 'outbound'",
    );
    expect(out).toEqual({
      body: "Hola Lucía, gracias por hospedarse con nosotros.",
      delivery_state: "sent",
    });
  });

  it("refuses a free-text job whose window closed before dispatch, without calling the API", async () => {
    const { threadId } = await guestWrites(
      GUEST_WA(),
      "Hola",
      new Date(Date.now() - 23.99 * 3600 * 1000),
    );
    const d = await draftOn(threadId, "Respuesta tardía");
    const queued = await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-late"),
      draftId: d.draftId,
      expectedRevision: d.revision,
    });
    expect(queued.status).toBe("queued");
    // Let the window pass: the job's recorded expiry is now in the past.
    await db.query(
      `update public.channel_jobs set normalized = jsonb_set(normalized, '{window_expires_at}',
         to_jsonb((now() - interval '1 minute')::text)) where direction = 'outbound'`,
    );
    const run = await worker().runOnce();
    expect(run).toMatchObject({ results: [{ result: "failed" }] });
    expect(graph.requests).toHaveLength(0);
    const [out] = await rows<{ delivery_state: string; error_code: string }>(
      "select delivery_state, error_code from public.messages where direction = 'outbound'",
    );
    expect(out).toEqual({ delivery_state: "failed", error_code: "whatsapp_window_closed" });
  });

  it("is explicit when WhatsApp is unconfigured or the thread has no WhatsApp recipient", async () => {
    const { threadId } = await guestWrites(GUEST_WA(), "Hola");
    const d = await draftOn(threadId, "Hola");
    const unconfigured = await messaging(reception, false).sendAsUser({
      idempotencyKey: newKey("wa-unconf"),
      draftId: d.draftId,
      expectedRevision: d.revision,
    });
    expect(unconfigured).toMatchObject({ status: "provider_pending", code: "channel_unavailable" });

    // Disabled account: the dispatch is not honoured.
    await db.query("update public.channel_accounts set enabled = false where channel = 'whatsapp'");
    const disabled = await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-disabled"),
      draftId: d.draftId,
      expectedRevision: d.revision,
    });
    expect(disabled).toMatchObject({ status: "provider_pending", code: "channel_unavailable" });
    await db.query("update public.channel_accounts set enabled = true where channel = 'whatsapp'");

    // A staff-created thread has no provider conversation (no WhatsApp ID to send to).
    const arrival = addDays(localToday(reception.actor.property.timezone), 40);
    const booking = ok(
      await reception.service.createReservation({
        idempotencyKey: newKey("wa-booking"),
        source: "direct",
        guest: { fullName: "Marta Ficticia", email: "marta.wa@example.test" },
        items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
      }),
    );
    const guestId = ok(await reception.service.getReservation(booking.reservationId)).guest.id;
    const t = ok(
      await messaging(reception).createThread({
        idempotencyKey: newKey("wa-thread"),
        channel: "whatsapp",
        guestId,
      }),
    );
    const d2 = await draftOn(t.threadId, "Hola");
    const none = await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-norcpt"),
      draftId: d2.draftId,
      expectedRevision: d2.revision,
    });
    expect(none).toMatchObject({ status: "not_sent", code: "recipient_unknown" });
    expect(
      await count("select count(*) n from public.channel_jobs where direction = 'outbound'"),
    ).toBe(0);
  });

  it("maps provider errors honestly: window rejection fails, 5xx needs reconciliation, unreachable retries", async () => {
    const { threadId } = await guestWrites(GUEST_WA(), "Hola");
    async function sendOne(body: string) {
      const d = await draftOn(threadId, body);
      const r = await messaging(reception).sendAsUser({
        idempotencyKey: newKey("wa-err"),
        draftId: d.draftId,
        expectedRevision: d.revision,
      });
      expect(r.status).toBe("queued");
      return r.status === "queued" ? r.messageId : "";
    }
    const m1 = await sendOne("uno");
    graph.respondNext(400, { error: { message: "Re-engagement message", code: 131047 } });
    expect(await worker().runOnce()).toMatchObject({ results: [{ result: "failed" }] });
    const m2 = await sendOne("dos");
    graph.respondNext(500, { error: { message: "internal", code: 1 } });
    expect(await worker().runOnce()).toMatchObject({
      results: [{ result: "needs_reconciliation" }],
    });
    const states = await rows<{ id: string; delivery_state: string; error_code: string }>(
      "select id, delivery_state, error_code from public.messages where id = any($1::uuid[])",
      [[m1, m2]],
    );
    expect(states.find((s) => s.id === m1)).toMatchObject({
      delivery_state: "failed",
      error_code: "whatsapp_window_closed",
    });
    expect(states.find((s) => s.id === m2)).toMatchObject({
      delivery_state: "queued",
      error_code: "whatsapp_provider_error",
    });
    // The capability flags are honest: no provider idempotency, so no blind resend.
    const wiring = workerWiring({ email: readEmailConfig({}), whatsapp: config, sql: db });
    const resolved = wiring.providers.resolve("whatsapp", config.accountRef);
    expect(
      resolved.status === "available" && resolved.adapter.capabilities.idempotentDelivery,
    ).toBe(false);

    await sendOne("tres");
    const closed = await startFakeGraph();
    await closed.close(); // a loopback port with nothing listening: connection refused
    const down = localConfig({ POSADA_WHATSAPP_GRAPH_BASE_URL: closed.url });
    expect(await worker(down).runOnce()).toMatchObject({
      results: [{ result: "retry_scheduled" }],
    });
  });

  it("parks a job queued for another mode instead of delivering it", async () => {
    const { threadId } = await guestWrites(GUEST_WA(), "Hola");
    const d = await draftOn(threadId, "Hola");
    const r = await createMessagingService(reception.client, reception.actor, {
      guests: createGuestService(reception.client, reception.actor),
      whatsappDispatch: { accountRef: config.accountRef, mode: "sandbox" },
    }).sendAsUser({
      idempotencyKey: newKey("wa-mode"),
      draftId: d.draftId,
      expectedRevision: d.revision,
    });
    expect(r.status).toBe("queued");
    expect(await worker().runOnce()).toMatchObject({ results: [{ result: "parked" }] });
    expect(graph.requests).toHaveLength(0);
  });
});

describe("status updates", () => {
  it("moves sent → delivered → read, ignores late/duplicate statuses and records failures", async () => {
    const waId = GUEST_WA();
    const { threadId } = await guestWrites(waId, "Hola");
    const d = await draftOn(threadId, "Bienvenida");
    await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-status"),
      draftId: d.draftId,
      expectedRevision: d.revision,
    });
    await worker().runOnce();
    const [{ external_message_id: wamid }] = (await rows<{ external_message_id: string }>(
      "select external_message_id from public.messages where direction = 'outbound'",
    )) as [{ external_message_id: string }];
    const state = async () =>
      (
        await rows<{ delivery_state: string }>(
          "select delivery_state from public.messages where external_message_id = $1",
          [wamid],
        )
      )[0]!.delivery_state;

    const delivered = statusWebhook({
      phoneNumberId: config.accountRef,
      wamid,
      status: "delivered",
      recipient: waId,
    });
    await post(delivered);
    expect((await post(delivered)).body.duplicates).toBe(1);
    await worker().runOnce();
    expect(await state()).toBe("delivered");
    await post(
      statusWebhook({ phoneNumberId: config.accountRef, wamid, status: "read", recipient: waId }),
    );
    await worker().runOnce();
    expect(await state()).toBe("read");
    // A late "sent" (out of order) never downgrades.
    await post(
      statusWebhook({ phoneNumberId: config.accountRef, wamid, status: "sent", recipient: waId }),
    );
    await worker().runOnce();
    expect(await state()).toBe("read");
    expect(
      await count(
        "select count(*) n from public.channel_jobs where direction = 'inbound' and state <> 'succeeded'",
      ),
    ).toBe(0);

    // A failed status on another message.
    const d2 = await draftOn(threadId, "Segundo");
    await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-status2"),
      draftId: d2.draftId,
      expectedRevision: d2.revision,
    });
    await worker().runOnce();
    const [m2] = await rows<{ external_message_id: string }>(
      "select external_message_id from public.messages where direction = 'outbound' and body = 'Segundo'",
    );
    await post(
      statusWebhook({
        phoneNumberId: config.accountRef,
        wamid: m2!.external_message_id,
        status: "failed",
        recipient: waId,
        errors: [{ code: 131026, title: "Message undeliverable" }],
      }),
    );
    await worker().runOnce();
    const [f] = await rows<{ delivery_state: string; error_code: string; error_detail: string }>(
      "select delivery_state, error_code, error_detail from public.messages where external_message_id = $1",
      [m2!.external_message_id],
    );
    expect(f).toEqual({
      delivery_state: "failed",
      error_code: "whatsapp_131026",
      error_detail: "Message undeliverable",
    });
  });

  it("retries a status for an unknown message a few times, then settles without error", async () => {
    await post(
      statusWebhook({
        phoneNumberId: config.accountRef,
        wamid: "wamid.NOPE",
        status: "delivered",
        recipient: GUEST_WA(),
      }),
    );
    expect(await worker().runOnce()).toMatchObject({ results: [{ result: "retry_scheduled" }] });
    await db.query("update public.channel_jobs set available_at = now() where state = 'pending'");
    expect(await worker().runOnce()).toMatchObject({ results: [{ result: "retry_scheduled" }] });
    await db.query("update public.channel_jobs set available_at = now() where state = 'pending'");
    expect(await worker().runOnce()).toMatchObject({ results: [{ result: "succeeded" }] });
  });

  it("never applies a status across properties", async () => {
    const waId = GUEST_WA();
    const { threadId } = await guestWrites(waId, "Hola");
    const d = await draftOn(threadId, "Hola");
    await messaging(reception).sendAsUser({
      idempotencyKey: newKey("wa-x"),
      draftId: d.draftId,
      expectedRevision: d.revision,
    });
    await worker().runOnce();
    const [m] = await rows<{ external_message_id: string }>(
      "select external_message_id from public.messages where direction = 'outbound'",
    );
    const { rows: r } = await db.query(
      "select private.whatsapp_apply_status($1, $2, 'read') as r",
      [LAGO, m!.external_message_id],
    );
    expect(r[0].r).toMatchObject({ found: false, applied: false });
  });
});
