// P11 unit checks: e-mail configuration modes, inbound signature/replay window, untrusted
// content sanitization, threading headers, SMTP error classification, honest capability flags
// and the messaging send-boundary outcomes. No network, no database.
import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/contracts/access";
import type { DispatchedJob, HandlerContext } from "@/modules/channels";
import {
  buildMail,
  classifySmtpError,
  createEmailAdapter,
  createSmtpTransport,
  emailSenderAllowed,
  emailDeliveryText,
  emailDispatch,
  htmlToText,
  normalizeMessageId,
  parseInboundEmail,
  parseReferences,
  readEmailConfig,
  receiveInboundEmail,
  signPayload,
  verifySignature,
  type EmailJob,
  type MailTransport,
} from "@/modules/email";
import { queueEmailTest } from "@/modules/email/test-send";
import { createMessagingService } from "@/modules/messaging";
import { emailSourceEventKey } from "@/modules/messaging/email-intake";
import type { AppSupabaseClient } from "@/platform/supabase/types";

const SECRET = "s".repeat(40);
const LOCAL_ENV = {
  POSADA_ENV_MODE: "local",
  POSADA_EMAIL_MODE: "local",
  POSADA_EMAIL_ACCOUNT_REF: "demo-volcan-correo",
  POSADA_EMAIL_SMTP_HOST: "127.0.0.1",
  POSADA_EMAIL_SMTP_PORT: "55085",
  POSADA_EMAIL_INBOUND_SECRET: SECRET,
};

describe("e-mail configuration modes", () => {
  it("is unconfigured when nothing is set, with Spanish text and no dispatch", () => {
    const c = readEmailConfig({});
    expect(c).toMatchObject({ state: "unconfigured", reason: "not_set" });
    expect(c.state === "unconfigured" && c.message).toContain("no está configurado");
    expect(emailDispatch(c)).toBeNull();
  });

  it("is always unconfigured in a public demo installation", () => {
    expect(readEmailConfig({ ...LOCAL_ENV, POSADA_DEMO_MODE: "1" })).toMatchObject({
      state: "unconfigured",
      reason: "demo_mode",
    });
  });

  it("configures local mode only for a loopback SMTP host in a local installation", () => {
    const c = readEmailConfig(LOCAL_ENV);
    expect(c).toMatchObject({
      state: "configured",
      mode: "local",
      accountRef: "demo-volcan-correo",
      smtp: { host: "127.0.0.1", port: 55085, secure: false, requireTls: false, auth: null },
      inboundSecret: SECRET,
    });
    expect(emailDispatch(c)).toEqual({ accountRef: "demo-volcan-correo", mode: "local" });
    expect(
      readEmailConfig({ ...LOCAL_ENV, POSADA_EMAIL_SMTP_HOST: "smtp.example.test" }),
    ).toMatchObject({ state: "unconfigured", reason: "invalid" });
    expect(readEmailConfig({ ...LOCAL_ENV, POSADA_ENV_MODE: "staging" })).toMatchObject({
      state: "unconfigured",
      reason: "invalid",
    });
  });

  it("keeps sandbox and live distinct from the installation mode and requires TLS", () => {
    const remote = { ...LOCAL_ENV, POSADA_EMAIL_SMTP_HOST: "smtp.example.test" };
    expect(readEmailConfig({ ...remote, POSADA_EMAIL_MODE: "live" })).toMatchObject({
      state: "unconfigured",
      reason: "invalid",
    });
    expect(
      readEmailConfig({ ...remote, POSADA_EMAIL_MODE: "sandbox", POSADA_ENV_MODE: "live" }),
    ).toMatchObject({ state: "unconfigured", reason: "invalid" });
    expect(
      readEmailConfig({ ...remote, POSADA_EMAIL_MODE: "sandbox", POSADA_ENV_MODE: "staging" }),
    ).toMatchObject({ state: "configured", mode: "sandbox", smtp: { requireTls: true } });
    expect(
      readEmailConfig({
        ...remote,
        POSADA_EMAIL_MODE: "live",
        POSADA_ENV_MODE: "live",
        POSADA_EMAIL_SMTP_SECURE: "true",
        POSADA_EMAIL_SMTP_PORT: "465",
      }),
    ).toMatchObject({
      state: "configured",
      mode: "live",
      smtp: { secure: true, requireTls: false },
    });
  });

  it("rejects invalid values without echoing secrets", () => {
    for (const env of [
      { ...LOCAL_ENV, POSADA_EMAIL_MODE: "prod" },
      { ...LOCAL_ENV, POSADA_EMAIL_ACCOUNT_REF: "bad ref!" },
      { ...LOCAL_ENV, POSADA_EMAIL_SMTP_PORT: "70000" },
      { ...LOCAL_ENV, POSADA_EMAIL_SMTP_USER: "only-user" },
      { ...LOCAL_ENV, POSADA_EMAIL_INBOUND_SECRET: "short-secret-value" },
    ]) {
      const c = readEmailConfig(env);
      expect(c.state).toBe("unconfigured");
      expect(JSON.stringify(c)).not.toContain("short-secret-value");
    }
  });
});

const GMAIL_ENV = {
  POSADA_ENV_MODE: "live",
  POSADA_EMAIL_MODE: "live",
  POSADA_EMAIL_ACCOUNT_REF: "gmail",
  POSADA_EMAIL_SMTP_HOST: "smtp.gmail.com",
  POSADA_EMAIL_SMTP_PORT: "465",
  POSADA_EMAIL_SMTP_SECURE: "true",
  POSADA_EMAIL_SMTP_USER: "posadaos.w11.fixture@gmail.com",
  POSADA_EMAIL_SMTP_PASSWORD: "abcd efgh ijkl mnop",
};

describe("Gmail SMTP", () => {
  it("accepts implicit TLS on 465 and requires STARTTLS on 587", () => {
    expect(readEmailConfig(GMAIL_ENV)).toMatchObject({
      state: "configured",
      smtp: { secure: true, requireTls: false, auth: { pass: "abcdefghijklmnop" } },
    });
    expect(
      readEmailConfig({
        ...GMAIL_ENV,
        POSADA_EMAIL_SMTP_PORT: "587",
        POSADA_EMAIL_SMTP_SECURE: "false",
      }),
    ).toMatchObject({ state: "configured", smtp: { secure: false, requireTls: true } });
  });

  it.each([
    { POSADA_EMAIL_SMTP_HOST: "smtp.example.test" },
    { POSADA_ENV_MODE: "staging" },
    { POSADA_EMAIL_SMTP_PORT: "25" },
    { POSADA_EMAIL_SMTP_SECURE: "false" },
    { POSADA_EMAIL_SMTP_PORT: "587" },
    { POSADA_EMAIL_SMTP_PASSWORD: "fictional-secret" },
    { POSADA_EMAIL_GMAIL_VERIFIED_ALIASES: "invalid-alias" },
  ])("rejects misconfigured Gmail without leaking credentials (%j)", (override) => {
    const config = readEmailConfig({ ...GMAIL_ENV, ...override });
    expect(config).toMatchObject({ state: "unconfigured", reason: "invalid" });
    expect(JSON.stringify(config)).not.toMatch(/fictional-secret|abcd/);
  });

  it("pins the sender to the Gmail login or an explicitly configured alias", async () => {
    const config = readEmailConfig({
      ...GMAIL_ENV,
      POSADA_EMAIL_GMAIL_VERIFIED_ALIASES: "recepcion@example.test",
    });
    if (config.state !== "configured") throw new Error("Gmail config missing");
    expect(emailSenderAllowed(config.smtp, "POSADAOS.W11.FIXTURE@gmail.com")).toBe(true);
    expect(emailSenderAllowed(config.smtp, "recepcion@example.test")).toBe(true);
    const adapter = createEmailAdapter({
      mode: config.mode,
      transport: createSmtpTransport(config.smtp),
    });
    const job = { ...JOB, mode: config.mode, from: { address: "otra@example.test", name: null } };
    expect(await adapter.deliver(dispatched(job), CTX)).toMatchObject({
      kind: "terminal",
      code: "gmail_from_mismatch",
    });
    expect(emailDeliveryText("gmail_from_mismatch", null)).toContain("El remitente debe coincidir");
  });

  it("reports a reached property cap as a Spanish validation result", async () => {
    const maybeSingle = vi.fn(async () => ({
      data: { address: "posadaos.w11.fixture@gmail.com" },
      error: null,
    }));
    const lookup = { select: vi.fn(() => lookup), eq: vi.fn(() => lookup), maybeSingle };
    const client = {
      from: vi.fn(() => lookup),
      rpc: vi.fn(async () => ({ error: { code: "PT422", details: "email_daily_cap" } })),
    } as unknown as AppSupabaseClient;
    const actor = {
      role: "owner",
      property: { id: "hotel" },
      permissions: new Set(["integrations.manage"]),
    } satisfies Parameters<typeof queueEmailTest>[1];
    expect(
      await queueEmailTest(client, actor, readEmailConfig(GMAIL_ENV), {
        recipient: "",
        requestId: crypto.randomUUID(),
      }),
    ).toMatchObject({
      status: "validation",
      code: "email_daily_cap",
      message: expect.stringContaining("100 correos en 24 horas"),
    });
  });
});

describe("inbound signature and replay window", () => {
  const now = new Date("2026-11-03T12:00:00Z");
  const ts = String(Math.floor(now.getTime() / 1000));
  const body = '{"message_id":"<a@b.test>"}';

  it("accepts a valid HMAC inside the window", () => {
    expect(
      verifySignature({
        secret: SECRET,
        rawBody: body,
        timestamp: ts,
        signature: signPayload(SECRET, ts, body),
        now,
      }),
    ).toEqual({ ok: true });
  });

  it("refuses tampered bodies, wrong secrets, malformed and missing signatures", () => {
    const good = signPayload(SECRET, ts, body);
    const check = (over: Partial<Parameters<typeof verifySignature>[0]>) =>
      verifySignature({
        secret: SECRET,
        rawBody: body,
        timestamp: ts,
        signature: good,
        now,
        ...over,
      });
    expect(check({ rawBody: body.replace("a@", "x@") })).toEqual({
      ok: false,
      code: "signature_invalid",
    });
    expect(check({ secret: "t".repeat(40) })).toMatchObject({ code: "signature_invalid" });
    expect(check({ signature: good.slice(0, -2) })).toMatchObject({ code: "signature_invalid" });
    expect(check({ signature: `${good}00` })).toMatchObject({ code: "signature_invalid" });
    expect(check({ signature: null })).toMatchObject({ code: "signature_missing" });
    expect(check({ timestamp: null })).toMatchObject({ code: "signature_missing" });
    expect(check({ timestamp: "12ab" })).toMatchObject({ code: "timestamp_invalid" });
  });

  it("refuses replays outside the five-minute window in either direction", () => {
    for (const shift of [-301, 301]) {
      const t = String(Number(ts) + shift);
      expect(
        verifySignature({
          secret: SECRET,
          rawBody: body,
          timestamp: t,
          signature: signPayload(SECRET, t, body),
          now,
        }),
      ).toEqual({ ok: false, code: "timestamp_expired" });
    }
    const edge = String(Number(ts) - 300);
    expect(
      verifySignature({
        secret: SECRET,
        rawBody: body,
        timestamp: edge,
        signature: signPayload(SECRET, edge, body),
        now,
      }).ok,
    ).toBe(true);
  });

  it("refuses before parsing or storing anything when unsigned or unconfigured", async () => {
    const config = readEmailConfig(LOCAL_ENV);
    const unsigned = await receiveInboundEmail({
      config,
      pool: null,
      rawBody: body,
      timestamp: ts,
      signature: "v1=00",
      now,
    });
    expect(unsigned).toMatchObject({ status: 401, body: { code: "signature_invalid" } });
    const off = await receiveInboundEmail({
      config: readEmailConfig({}),
      pool: null,
      rawBody: body,
      timestamp: ts,
      signature: signPayload(SECRET, ts, body),
      now,
    });
    expect(off).toMatchObject({ status: 503, body: { code: "email_inbound_unconfigured" } });
    expect(off.body.message).toContain("no está configurada");
    const big = "x".repeat(600 * 1024);
    expect(
      await receiveInboundEmail({
        config,
        pool: null,
        rawBody: big,
        timestamp: ts,
        signature: signPayload(SECRET, ts, big),
        now,
      }),
    ).toMatchObject({ status: 413 });
  });
});

describe("untrusted inbound content", () => {
  it("reduces HTML to text: no scripts, styles, remote images, frames or markup", () => {
    const html = `<html><head><title>t</title><style>body{background:url(https://x.test/a.png)}</style>
      <script>alert(1)</script></head><body><p>Hola <b>equipo</b>,</p>
      <img src="https://tracker.example.test/pixel.gif" width=1><iframe src="https://evil.test"></iframe>
      <!-- <img src=x onerror=alert(1)> --><ul><li>Llegamos tarde</li><li>2 personas</li></ul>
      <p>Saludos &amp; gracias &lt;3 &#x1F600; &aacute;</p><svg><script>x()</script></svg></body></html>`;
    const text = htmlToText(html);
    expect(text).toContain("Hola equipo,");
    expect(text).toContain("• Llegamos tarde");
    expect(text).toContain("Saludos & gracias <3 😀 á");
    for (const banned of ["alert", "tracker", "https://", "<p", "<b", "iframe", "onerror", "x()"]) {
      expect(text).not.toContain(banned);
    }
  });

  it("normalizes a provider event into minimized plain text with safe identifiers", () => {
    const parsed = parseInboundEmail({
      event_id: "evt-1",
      message_id: "abc123@mail.example.test",
      in_reply_to: "<q1@demo-volcan.test>",
      references: "<root@demo-volcan.test> junk <q1@demo-volcan.test> <root@demo-volcan.test>",
      from: { address: "  Ana@Example.TEST ", name: "Ana‮ Ficticia\u0007" },
      subject: "Re:   Llegada\n\ttarde",
      html: "<div>Gracias<br>Ana</div>",
      received_at: "2026-11-03T10:00:00-06:00",
      attachments: [{ filename: "pase.pdf", content_type: "application/pdf", size_bytes: 1200 }],
      to: ["reservas@demo-volcan.test"],
    });
    expect(parsed).toEqual({
      ok: true,
      eventId: "evt-1",
      email: {
        message_id: "<abc123@mail.example.test>",
        in_reply_to: "<q1@demo-volcan.test>",
        references: ["<root@demo-volcan.test>", "<q1@demo-volcan.test>"],
        from_address: "ana@example.test",
        from_name: "Ana Ficticia",
        subject: "Re: Llegada tarde",
        text: "Gracias\nAna",
        occurred_at: "2026-11-03T16:00:00.000Z",
        attachments: [{ name: "pase.pdf", content_type: "application/pdf", size_bytes: 1200 }],
        converted_from_html: true,
      },
    });
  });

  it("prefers the text part, uses the Message-ID as event id and refuses invalid events", () => {
    const ok = parseInboundEmail({
      message_id: "<m@x.test>",
      from: { address: "a@x.test" },
      text: "Hola\r\n\r\n\r\n\r\nchao",
      html: "<p>ignorado</p>",
    });
    expect(ok).toMatchObject({ ok: true, eventId: "<m@x.test>", email: { text: "Hola\n\nchao" } });
    expect(
      parseInboundEmail({ message_id: "nope", from: { address: "a@x.test" }, text: "x" }),
    ).toEqual({ ok: false, code: "message_id_invalid" });
    expect(
      parseInboundEmail({ message_id: "<m@x.test>", from: { address: "no-at" }, text: "x" }),
    ).toEqual({ ok: false, code: "sender_invalid" });
    expect(
      parseInboundEmail({ message_id: "<m@x.test>", from: { address: "a@x.test" }, html: "<img>" }),
    ).toEqual({ ok: false, code: "body_required" });
    expect(parseInboundEmail("x")).toEqual({ ok: false, code: "payload_invalid" });
    const long = parseInboundEmail({
      message_id: "<m@x.test>",
      from: { address: "a@x.test" },
      text: "a".repeat(30_000),
    });
    expect(long.ok && long.email.text.length).toBeLessThanOrEqual(20_000);
  });

  it("parses Message-ID lists defensively", () => {
    expect(normalizeMessageId("<a b@c>")).toBeNull();
    expect(normalizeMessageId(42)).toBeNull();
    const many = Array.from({ length: 80 }, (_, i) => `<r${i}@x.test>`);
    const refs = parseReferences(many);
    expect(refs).toHaveLength(50);
    expect(refs[0]).toBe("<r0@x.test>");
    expect(refs.at(-1)).toBe("<r79@x.test>");
  });
});

const JOB: EmailJob = {
  message_id: "62000000-0000-4000-8000-000000000001",
  thread_id: "60000000-0000-4000-8000-000000000001",
  mode: "local",
  from: { address: "reservas@demo-volcan.test", name: "Hotel Demo Volcán" },
  to: "ana@example.test",
  subject: "Re: Llegada",
  text: "Hola Ana",
  message_id_header: "<62000000-0000-4000-8000-000000000001@demo-volcan.test>",
  in_reply_to: "<q1@example.test>",
  references: ["<root@demo-volcan.test>", "<q1@example.test>"],
};

function dispatched(normalized: unknown, kind = "message.send"): DispatchedJob {
  return {
    id: "j1",
    direction: "outbound",
    propertyId: "p",
    provider: "email",
    accountRef: "demo-volcan-correo",
    kind,
    payloadVersion: 1,
    payloadHash: "0".repeat(64),
    payloadRef: null,
    normalized: normalized as Record<string, unknown>,
    correlationId: "c",
    causationId: null,
    revision: null,
  };
}
const CTX: HandlerContext = {
  jobId: "j1",
  propertyId: "p",
  correlationId: "c",
  attempt: 1,
  idempotencyKey: "outbox:v1:email:demo:message:x",
  leaseExpiresAt: new Date(Date.now() + 60_000),
};

describe("SMTP adapter", () => {
  it("sets Message-ID, In-Reply-To and References and blocks file/URL access", () => {
    const mail = buildMail(JOB);
    expect(mail).toMatchObject({
      messageId: JOB.message_id_header,
      inReplyTo: "<q1@example.test>",
      references: ["<root@demo-volcan.test>", "<q1@example.test>"],
      disableFileAccess: true,
      disableUrlAccess: true,
      to: "ana@example.test",
    });
    const first = buildMail({ ...JOB, in_reply_to: null, references: [] });
    expect(first).not.toHaveProperty("inReplyTo");
    expect(first).not.toHaveProperty("references");
  });

  it("declares honest capabilities: SMTP delivery is not idempotent", () => {
    const adapter = createEmailAdapter({
      mode: "local",
      transport: { sendMail: async () => ({}) },
    });
    expect(adapter.provider).toBe("email");
    expect(adapter.capabilities.idempotentDelivery).toBe(false);
    expect([...adapter.capabilities.outboundKinds]).toEqual(["message.send"]);
  });

  it("reports success only after the transport accepted, with the Message-ID as reference", async () => {
    const sent: unknown[] = [];
    const transport: MailTransport = {
      sendMail: async (mail) => {
        sent.push(mail);
        return { messageId: mail.messageId, accepted: [mail.to], rejected: [] };
      },
    };
    const adapter = createEmailAdapter({ mode: "local", transport });
    expect(await adapter.deliver(dispatched(JOB), CTX)).toEqual({
      kind: "succeeded",
      externalRef: JOB.message_id_header,
    });
    expect(sent).toHaveLength(1);
  });

  it("never sends a job queued for another mode, an invalid payload or a rejected recipient", async () => {
    let calls = 0;
    const transport: MailTransport = {
      sendMail: async () => {
        calls += 1;
        return { rejected: ["ana@example.test"] };
      },
    };
    const live = createEmailAdapter({ mode: "live", transport });
    expect(await live.deliver(dispatched(JOB), CTX)).toEqual({
      kind: "provider_unavailable",
      code: "provider_unconfigured",
    });
    expect(calls).toBe(0);
    const local = createEmailAdapter({ mode: "local", transport });
    expect(await local.deliver(dispatched({ ...JOB, to: "not-an-email" }), CTX)).toEqual({
      kind: "terminal",
      code: "email_payload_invalid",
    });
    expect(await local.deliver(dispatched(JOB, "inventory.publish"), CTX)).toMatchObject({
      kind: "provider_unavailable",
    });
    expect(calls).toBe(0);
    expect(await local.deliver(dispatched(JOB), CTX)).toEqual({
      kind: "terminal",
      code: "smtp_recipient_rejected",
    });
  });

  it("classifies SMTP failures without keeping provider text", () => {
    expect(classifySmtpError({ code: "ECONNECTION", command: "CONN" })).toEqual({
      kind: "retryable",
      code: "smtp_unreachable",
    });
    expect(classifySmtpError({ code: "EENVELOPE", responseCode: 451, command: "RCPT TO" })).toEqual(
      { kind: "retryable", code: "smtp_temporary_failure" },
    );
    expect(classifySmtpError({ code: "EENVELOPE", responseCode: 550, command: "RCPT TO" })).toEqual(
      { kind: "terminal", code: "smtp_recipient_rejected" },
    );
    expect(classifySmtpError({ code: "EMESSAGE", responseCode: 554, command: "DATA" })).toEqual({
      kind: "terminal",
      code: "smtp_message_rejected",
    });
    expect(classifySmtpError({ code: "EAUTH", responseCode: 535 })).toEqual({
      kind: "terminal",
      code: "smtp_auth_failed",
    });
    // A socket failure after the message data started may or may not have delivered.
    expect(classifySmtpError({ code: "ETIMEDOUT", command: "DATA" })).toEqual({
      kind: "unknown",
      code: "smtp_outcome_unknown",
    });
    expect(classifySmtpError(new Error("boom"))).toMatchObject({ kind: "unknown" });
  });

  it("maps a thrown transport error through the classification", async () => {
    const adapter = createEmailAdapter({
      mode: "local",
      transport: {
        sendMail: async () => {
          throw Object.assign(new Error("connect ECONNREFUSED ana@example.test"), {
            code: "ECONNECTION",
            command: "CONN",
          });
        },
      },
    });
    const outcome = await adapter.deliver(dispatched(JOB), CTX);
    expect(outcome).toEqual({ kind: "retryable", code: "smtp_unreachable" });
    expect(JSON.stringify(outcome)).not.toContain("ana@");
  });

  it("explains delivery codes in Spanish", () => {
    expect(emailDeliveryText("smtp_outcome_unknown", null)).toContain("conciliación");
    expect(emailDeliveryText("provider_unconfigured", null)).toContain("sin enviarse");
    expect(emailDeliveryText(null, null)).toBeNull();
    expect(emailDeliveryText("otro", "Texto")).toBe("Texto");
  });

  it("derives a stable, bounded message source key from the job key", () => {
    const a = emailSourceEventKey("inbox:v1:email:demo:evt:%3Cm%40x%3E");
    expect(a).toBe(emailSourceEventKey("inbox:v1:email:demo:evt:%3Cm%40x%3E"));
    expect(a).toMatch(/^email:[0-9a-f]{64}$/);
  });
});

describe("messaging send boundary with e-mail dispatch", () => {
  const actor: Actor = {
    userId: "u1",
    email: null,
    displayName: "Demo",
    role: "reception",
    permissions: new Set(["messages.view", "messages.send"]),
    property: {
      id: "10000000-0000-4000-8000-000000000001",
      slug: "demo-volcan",
      name: "Posada Demo",
      timezone: "America/Costa_Rica",
      defaultCurrency: "USD",
      isFixture: true,
    },
  };
  function client(data: unknown) {
    const calls: Record<string, unknown>[] = [];
    const c = {
      rpc: async (_fn: string, args: Record<string, unknown>) => {
        calls.push(args);
        return { data, error: null };
      },
    } as unknown as AppSupabaseClient;
    return { c, calls };
  }
  const guests = {
    getGuest: async () => ({ status: "not_found" as const, code: "x", message: "x" }),
  };

  it("passes the server dispatch and reports queued, never sent", async () => {
    const { c, calls } = client({
      thread_id: "t",
      draft_id: "d",
      revision: 2,
      outcome: "queued",
      channel: "email",
      mode: "local",
      attempt_id: 3,
      message_id: "m",
      replayed: false,
    });
    const service = createMessagingService(c, actor, {
      guests,
      emailDispatch: { accountRef: "demo-volcan-correo", mode: "local" },
    });
    const r = await service.sendAsUser({
      idempotencyKey: "unit-key-0001",
      draftId: "61000000-0000-4000-8000-000000000001",
      expectedRevision: 1,
    });
    expect(r).toMatchObject({
      status: "queued",
      code: "message_queued",
      mode: "local",
      messageId: "m",
      attemptId: 3,
    });
    expect(r.status === "queued" && r.message).toContain("buzón de pruebas");
    expect(calls[0]!.p_payload).toEqual({
      draft_id: "61000000-0000-4000-8000-000000000001",
      expected_revision: 1,
      dispatch: { account_ref: "demo-volcan-correo", mode: "local" },
    });
  });

  it("omits dispatch when e-mail is unconfigured", async () => {
    const { c, calls } = client({
      thread_id: "t",
      draft_id: "d",
      revision: 1,
      outcome: "channel_unavailable",
      channel: "email",
      attempt_id: 1,
      replayed: false,
    });
    const service = createMessagingService(c, actor, { guests, emailDispatch: null });
    const r = await service.sendAsUser({
      idempotencyKey: "unit-key-0002",
      draftId: "61000000-0000-4000-8000-000000000001",
      expectedRevision: 1,
    });
    expect(r).toMatchObject({ status: "provider_pending", code: "channel_unavailable" });
    expect(calls[0]!.p_payload).not.toHaveProperty("dispatch");
  });
});
