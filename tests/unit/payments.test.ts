// P08 unit checks: configuration modes, webhook signature verification and evidence
// normalization of the simulated test provider. No database, provider or network.
import { describe, expect, it } from "vitest";
import {
  ATTEMPT_STATE_LABELS,
  ATTEMPT_STATES,
  createSimulatedProvider,
  readPaymentConfig,
  REFUND_STATE_LABELS,
  REFUND_STATES,
  signPaymentPayload,
  signSimulatedWebhook,
  simulatedEvidence,
  verifyPaymentSignature,
  type PaymentConfig,
} from "@/modules/payments";

const SECRET = "s".repeat(40);
const BASE = {
  POSADA_PAYMENT_PROVIDER: "simulado",
  POSADA_PAYMENT_ACCOUNT_REF: "demo-pagos",
  POSADA_PAYMENT_WEBHOOK_SECRET: SECRET,
  POSADA_APP_PORT: "3104",
};

describe("readPaymentConfig", () => {
  it("is unconfigured with a Spanish pending message when unset", () => {
    const c = readPaymentConfig({});
    expect(c).toMatchObject({ state: "unconfigured", reason: "not_set" });
    if (c.state === "unconfigured") expect(c.message).toMatch(/No hay un procesador/);
  });
  it("demo mode is always unconfigured, even with a provider set", () => {
    expect(readPaymentConfig({ ...BASE, POSADA_DEMO_MODE: "1" })).toMatchObject({
      state: "unconfigured",
      reason: "demo_mode",
    });
  });
  it("configures the simulated provider in test mode with a loopback webhook URL", () => {
    expect(readPaymentConfig(BASE)).toMatchObject({
      state: "configured",
      provider: "simulado",
      mode: "test",
      webhookUrl: "http://127.0.0.1:3104/api/canales/pagos/webhook",
    });
  });
  it("refuses the simulator in live mode, unknown providers and weak secrets", () => {
    expect(readPaymentConfig({ ...BASE, POSADA_ENV_MODE: "live" })).toMatchObject({
      reason: "invalid",
    });
    expect(readPaymentConfig({ ...BASE, POSADA_PAYMENT_PROVIDER: "stripe" })).toMatchObject({
      reason: "invalid",
    });
    expect(readPaymentConfig({ ...BASE, POSADA_PAYMENT_WEBHOOK_SECRET: "short" })).toMatchObject({
      reason: "invalid",
    });
    const invalid = readPaymentConfig({ ...BASE, POSADA_PAYMENT_WEBHOOK_SECRET: "short" });
    if (invalid.state === "unconfigured") expect(invalid.message).not.toContain("short");
  });
});

describe("payment webhook signature", () => {
  const now = new Date("2026-11-04T12:00:00Z");
  const ts = String(Math.floor(now.getTime() / 1000));
  const body = '{"id":"evt_1"}';
  it("accepts a valid signature inside the replay window", () => {
    expect(
      verifyPaymentSignature({
        secret: SECRET,
        rawBody: body,
        timestamp: ts,
        signature: signPaymentPayload(SECRET, ts, body),
        now,
      }),
    ).toEqual({ ok: true });
  });
  it("rejects tampering, wrong secrets, missing headers and old timestamps", () => {
    const sig = signPaymentPayload(SECRET, ts, body);
    expect(
      verifyPaymentSignature({
        secret: SECRET,
        rawBody: body + " ",
        timestamp: ts,
        signature: sig,
        now,
      }),
    ).toMatchObject({ code: "signature_invalid" });
    expect(
      verifyPaymentSignature({
        secret: "x".repeat(40),
        rawBody: body,
        timestamp: ts,
        signature: sig,
        now,
      }),
    ).toMatchObject({ code: "signature_invalid" });
    expect(
      verifyPaymentSignature({
        secret: SECRET,
        rawBody: body,
        timestamp: null,
        signature: sig,
        now,
      }),
    ).toMatchObject({ code: "signature_missing" });
    expect(
      verifyPaymentSignature({
        secret: SECRET,
        rawBody: body,
        timestamp: "abc",
        signature: sig,
        now,
      }),
    ).toMatchObject({ code: "timestamp_invalid" });
    const later = new Date(now.getTime() + 301_000);
    expect(
      verifyPaymentSignature({
        secret: SECRET,
        rawBody: body,
        timestamp: ts,
        signature: sig,
        now: later,
      }),
    ).toMatchObject({ code: "timestamp_expired" });
    expect(
      verifyPaymentSignature({
        secret: SECRET,
        rawBody: body,
        timestamp: ts,
        signature: "v1=00",
        now,
      }),
    ).toMatchObject({ code: "signature_invalid" });
  });
});

describe("simulated provider webhook normalization", () => {
  const config = readPaymentConfig(BASE) as Extract<PaymentConfig, { state: "configured" }>;
  const provider = createSimulatedProvider({
    sql: { query: async () => ({ rows: [] }) },
    config,
  });
  const body = {
    id: `evt_${"a".repeat(32)}`,
    type: "payment.succeeded" as const,
    data: {
      checkout_reference: `simcs_${"b".repeat(32)}`,
      payment_reference: `simpay_${"c".repeat(32)}`,
      amount_minor: "30000",
      currency: "USD",
    },
  };
  it("verifies and keeps only whitelisted fields (card data is dropped)", () => {
    const signed = signSimulatedWebhook(SECRET, {
      ...body,
      data: { ...body.data, card_number: "4242424242424242" } as typeof body.data,
    });
    const result = provider.verifyWebhook({
      rawBody: signed.body,
      headers: { get: (n) => (signed.headers as Record<string, string>)[n] ?? null },
      now: new Date(),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(JSON.stringify(result.evidence)).not.toContain("4242");
      expect(result.evidence).toMatchObject({ type: "payment.succeeded", amountMinor: "30000" });
    }
  });
  it("rejects malformed amounts even when signed", () => {
    const signed = signSimulatedWebhook(SECRET, {
      ...body,
      data: { ...body.data, amount_minor: "-5" },
    });
    const result = provider.verifyWebhook({
      rawBody: signed.body,
      headers: { get: (n) => (signed.headers as Record<string, string>)[n] ?? null },
      now: new Date(),
    });
    expect(result).toMatchObject({ ok: false, status: 422 });
  });
  it("maps refund request keys back to our refund id", () => {
    const id = "11111111-2222-4333-8444-555555555555";
    expect(
      simulatedEvidence({
        id: `evt_${"d".repeat(32)}`,
        type: "refund.succeeded",
        data: {
          checkout_reference: body.data.checkout_reference,
          refund_request_key: `refund:${id}`,
        },
      }).refundId,
    ).toBe(id);
  });
});

describe("Spanish state labels", () => {
  it("cover every attempt and refund state", () => {
    for (const s of ATTEMPT_STATES) expect(ATTEMPT_STATE_LABELS[s]).toBeTruthy();
    for (const s of REFUND_STATES) expect(REFUND_STATE_LABELS[s]).toBeTruthy();
  });
});
