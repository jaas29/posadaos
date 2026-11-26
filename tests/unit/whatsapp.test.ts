// P12 unit evidence: signature/handshake checks, webhook normalization, configuration modes and
// Graph API response classification. Fictional values only.
import { describe, expect, it } from "vitest";
import {
  buildGraphMessage,
  classifyGraphResponse,
  parseWebhook,
  readWhatsAppConfig,
  signBody,
  verifyHandshake,
  verifySignature,
  whatsappDeliveryText,
  whatsappDispatch,
} from "@/modules/whatsapp";
import { inboundImageWebhook, inboundTextWebhook, statusWebhook } from "../fixtures/fake-graph";

const SECRET = "secreto-ficticio-de-prueba-1234";
const BASE = {
  POSADA_ENV_MODE: "local",
  POSADA_WHATSAPP_MODE: "local",
  POSADA_WHATSAPP_ACCOUNT_REF: "100000000000001",
  POSADA_WHATSAPP_ACCESS_TOKEN: "token-ficticio",
  POSADA_WHATSAPP_APP_SECRET: SECRET,
  POSADA_WHATSAPP_VERIFY_TOKEN: "verificar-ficticio",
  POSADA_WHATSAPP_GRAPH_BASE_URL: "http://127.0.0.1:4107",
};

describe("signature", () => {
  const raw = '{"object":"whatsapp_business_account","entry":[]}';
  it("accepts the HMAC-SHA256 of the exact raw body and rejects anything else", () => {
    const sig = signBody(raw, SECRET);
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifySignature(raw, sig, SECRET)).toBe(true);
    expect(verifySignature(raw, sig.toUpperCase().replace("SHA256=", "sha256="), SECRET)).toBe(
      true,
    );
    expect(verifySignature(raw + " ", sig, SECRET)).toBe(false);
    expect(verifySignature(raw, sig, "otro-secreto-ficticio-123")).toBe(false);
    expect(verifySignature(raw, null, SECRET)).toBe(false);
    expect(verifySignature(raw, "sha1=" + sig.slice(7), SECRET)).toBe(false);
    expect(verifySignature(raw, sig.slice(0, -2), SECRET)).toBe(false);
    expect(verifySignature(raw, sig, "")).toBe(false);
  });

  it("verifies the handshake token and requires subscribe mode and a challenge", () => {
    const p = (o: Record<string, string>) => new URLSearchParams(o);
    expect(
      verifyHandshake(
        p({ "hub.mode": "subscribe", "hub.verify_token": "tok-12345", "hub.challenge": "42" }),
        "tok-12345",
      ),
    ).toEqual({ ok: true, challenge: "42" });
    expect(
      verifyHandshake(
        p({ "hub.mode": "subscribe", "hub.verify_token": "tok-1234", "hub.challenge": "42" }),
        "tok-12345",
      ).ok,
    ).toBe(false);
    expect(
      verifyHandshake(p({ "hub.mode": "subscribe", "hub.verify_token": "tok-12345" }), "tok-12345")
        .ok,
    ).toBe(false);
  });
});

describe("webhook normalization", () => {
  it("normalizes text, media and statuses with stable event ids and hashes", () => {
    const text = parseWebhook(
      JSON.stringify(
        inboundTextWebhook({
          phoneNumberId: "100000000000001",
          waId: "50600008801",
          wamid: "wamid.A",
          text: "Hola",
          name: "Ana",
        }),
      ),
    );
    expect(text.items).toHaveLength(1);
    expect(text.items[0]).toMatchObject({
      accountRef: "100000000000001",
      kind: "whatsapp.received",
      providerEventId: "wamid.A",
      normalized: {
        wamid: "wamid.A",
        wa_id: "50600008801",
        profile_name: "Ana",
        body: "Hola",
        attachments: [],
      },
    });
    const again = parseWebhook(
      JSON.stringify(
        inboundTextWebhook({
          phoneNumberId: "100000000000001",
          waId: "50600008801",
          wamid: "wamid.A",
          text: "Hola",
          name: "Ana",
          at: new Date(text.items[0]!.occurredAt!),
        }),
      ),
    );
    expect(again.items[0]!.payloadHash).toBe(text.items[0]!.payloadHash);

    const media = parseWebhook(
      JSON.stringify(
        inboundImageWebhook({
          phoneNumberId: "100000000000001",
          waId: "50600008801",
          wamid: "wamid.B",
        }),
      ),
    );
    expect(media.items[0]!.normalized).toMatchObject({
      type: "image",
      attachments: [
        { name: "imagen", content_type: "image/jpeg", provider_ref: "media-ficticio-1" },
      ],
    });

    const status = parseWebhook(
      JSON.stringify(
        statusWebhook({
          phoneNumberId: "100000000000001",
          wamid: "wamid.C",
          status: "read",
          recipient: "50600008801",
        }),
      ),
    );
    expect(status.items[0]).toMatchObject({
      kind: "whatsapp.status",
      providerEventId: "wamid.C:read",
      normalized: { wamid: "wamid.C", status: "read", errors: [] },
    });
  });

  it("skips foreign objects and malformed entries instead of guessing", () => {
    expect(parseWebhook('{"object":"page","entry":[]}')).toEqual({ items: [], skipped: 1 });
    const bad = inboundTextWebhook({
      phoneNumberId: "abc",
      waId: "50600008801",
      wamid: "w",
      text: "x",
    });
    expect(parseWebhook(JSON.stringify(bad)).items).toHaveLength(0);
    expect(() => parseWebhook("no es json")).toThrow();
  });
});

describe("configuration", () => {
  it("is unconfigured by default and in demo mode, with Spanish reasons", () => {
    expect(readWhatsAppConfig({})).toMatchObject({ state: "unconfigured", reason: "not_set" });
    expect(readWhatsAppConfig({ ...BASE, POSADA_DEMO_MODE: "1" })).toMatchObject({
      state: "unconfigured",
      reason: "demo_mode",
    });
    expect(whatsappDispatch(readWhatsAppConfig({}))).toBeNull();
  });

  it("keeps local, sandbox and live distinct", () => {
    const local = readWhatsAppConfig(BASE);
    expect(local).toMatchObject({ state: "configured", mode: "local" });
    expect(whatsappDispatch(local)).toEqual({ accountRef: "100000000000001", mode: "local" });
    // Local mode never points at a non-loopback host.
    expect(
      readWhatsAppConfig({ ...BASE, POSADA_WHATSAPP_GRAPH_BASE_URL: "https://graph.facebook.com" }),
    ).toMatchObject({ state: "unconfigured", reason: "invalid" });
    // Sandbox/live need HTTPS to a real host; live needs a live installation.
    expect(
      readWhatsAppConfig({
        ...BASE,
        POSADA_WHATSAPP_MODE: "sandbox",
        POSADA_WHATSAPP_GRAPH_BASE_URL: "",
      }),
    ).toMatchObject({
      state: "configured",
      mode: "sandbox",
      graphBaseUrl: "https://graph.facebook.com",
    });
    expect(
      readWhatsAppConfig({
        ...BASE,
        POSADA_WHATSAPP_MODE: "live",
        POSADA_WHATSAPP_GRAPH_BASE_URL: "",
      }),
    ).toMatchObject({ state: "unconfigured", reason: "invalid" });
    expect(readWhatsAppConfig({ ...BASE, POSADA_WHATSAPP_APP_SECRET: "corto" })).toMatchObject({
      state: "unconfigured",
      reason: "invalid",
    });
    const message = readWhatsAppConfig({ ...BASE, POSADA_WHATSAPP_ACCESS_TOKEN: "" });
    expect(message.state === "unconfigured" && message.message).not.toContain("token-ficticio");
  });
});

describe("Graph API mapping", () => {
  it("builds text and template bodies", () => {
    expect(
      buildGraphMessage({
        type: "template",
        message_id: crypto.randomUUID(),
        thread_id: crypto.randomUUID(),
        mode: "local",
        to: "50600008801",
        template: { name: "aviso", language: "es", params: [] },
      }),
    ).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "50600008801",
      type: "template",
      template: { name: "aviso", language: { code: "es" } },
    });
  });

  it("classifies responses honestly", () => {
    expect(classifyGraphResponse(200, { messages: [{ id: "wamid.X" }] })).toEqual({
      kind: "succeeded",
      externalRef: "wamid.X",
    });
    expect(classifyGraphResponse(200, {})).toMatchObject({ kind: "unknown" });
    expect(classifyGraphResponse(429, {})).toMatchObject({
      kind: "retryable",
      code: "whatsapp_rate_limited",
    });
    expect(classifyGraphResponse(400, { error: { code: 131047 } })).toEqual({
      kind: "terminal",
      code: "whatsapp_window_closed",
    });
    expect(classifyGraphResponse(400, { error: { code: 132001 } })).toEqual({
      kind: "terminal",
      code: "whatsapp_template_rejected",
    });
    expect(classifyGraphResponse(401, { error: { code: 190 } })).toEqual({
      kind: "terminal",
      code: "whatsapp_auth_failed",
    });
    expect(classifyGraphResponse(503, null)).toMatchObject({ kind: "unknown" });
    expect(classifyGraphResponse(400, { error: { code: 100 } })).toEqual({
      kind: "terminal",
      code: "whatsapp_rejected",
    });
  });

  it("explains delivery codes in Spanish", () => {
    expect(whatsappDeliveryText("whatsapp_window_closed", null)).toContain("ventana de atención");
    expect(whatsappDeliveryText("whatsapp_131026", "Message undeliverable")).toBe(
      "WhatsApp informó que el mensaje falló (código 131026): Message undeliverable.",
    );
  });
});
