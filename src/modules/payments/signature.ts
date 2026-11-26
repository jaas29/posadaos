// Webhook authentication for the simulated test provider (P08):
//   X-Posada-Payment-Timestamp: <unix seconds>
//   X-Posada-Payment-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>
// A real processor brings its own scheme; its adapter must verify it with the same rigor
// (authenticated, constant-time compare, bounded replay window) before anything is stored.
import { createHmac, timingSafeEqual } from "node:crypto";

export const PAYMENT_SIGNATURE_HEADER = "x-posada-payment-signature";
export const PAYMENT_TIMESTAMP_HEADER = "x-posada-payment-timestamp";
export const PAYMENT_REPLAY_WINDOW_SECONDS = 300;

export type PaymentSignatureCheck =
  | { ok: true }
  | {
      ok: false;
      code: "signature_missing" | "signature_invalid" | "timestamp_invalid" | "timestamp_expired";
    };

export function signPaymentPayload(secret: string, timestamp: string, rawBody: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

export function verifyPaymentSignature(input: {
  secret: string;
  rawBody: string;
  timestamp: string | null;
  signature: string | null;
  now: Date;
}): PaymentSignatureCheck {
  if (!input.signature || !input.timestamp) return { ok: false, code: "signature_missing" };
  if (!/^\d{1,12}$/.test(input.timestamp)) return { ok: false, code: "timestamp_invalid" };
  const age = Math.abs(input.now.getTime() / 1000 - Number(input.timestamp));
  if (!(age <= PAYMENT_REPLAY_WINDOW_SECONDS)) return { ok: false, code: "timestamp_expired" };
  const expected = Buffer.from(signPaymentPayload(input.secret, input.timestamp, input.rawBody));
  const given = Buffer.from(input.signature.trim());
  const same =
    given.length === expected.length
      ? timingSafeEqual(given, expected)
      : (timingSafeEqual(expected, expected), false);
  return same ? { ok: true } : { ok: false, code: "signature_invalid" };
}
