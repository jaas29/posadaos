// Webhook request authentication (P12).
// ASSUMED (not verified against current Meta docs): the POST carries
// `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw request body keyed by the app secret>`.
// The comparison runs over the exact raw bytes received, before any JSON parsing, in constant time.
import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-hub-signature-256";
const PREFIX = "sha256=";

export function signBody(rawBody: Uint8Array | string, appSecret: string): string {
  return PREFIX + createHmac("sha256", appSecret).update(rawBody).digest("hex");
}

export function verifySignature(
  rawBody: Uint8Array | string,
  header: string | null | undefined,
  appSecret: string,
): boolean {
  if (!header || !appSecret) return false;
  const value = header.trim();
  if (!value.toLowerCase().startsWith(PREFIX)) return false;
  const hex = value.slice(PREFIX.length).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const received = Buffer.from(hex, "hex");
  // Both buffers are 32 bytes here, so timingSafeEqual never throws on a length mismatch.
  return received.length === expected.length && timingSafeEqual(received, expected);
}

/**
 * GET verification handshake.
 * ASSUMED: Meta sends `hub.mode=subscribe`, `hub.verify_token` and `hub.challenge`, and expects
 * the challenge echoed as plain text with HTTP 200 when the token matches.
 */
export function verifyHandshake(
  params: URLSearchParams,
  verifyToken: string,
): { ok: true; challenge: string } | { ok: false } {
  const mode = params.get("hub.mode");
  const token = params.get("hub.verify_token") ?? "";
  const challenge = params.get("hub.challenge") ?? "";
  if (mode !== "subscribe" || !challenge || challenge.length > 200) return { ok: false };
  const a = Buffer.from(token);
  const b = Buffer.from(verifyToken);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false };
  return { ok: true, challenge };
}
