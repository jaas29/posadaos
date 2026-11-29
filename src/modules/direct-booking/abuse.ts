import { createHash } from "node:crypto";
import { isIP } from "node:net";

export function bookingClientIp(
  headers: Pick<Headers, "get">,
  env: Record<string, string | undefined> = process.env,
) {
  const header =
    env.POSADA_DIRECT_BOOKING_IP_HEADER ||
    (env.NETLIFY === "true" ? "x-nf-client-connection-ip" : null);
  const value = header ? headers.get(header)?.trim() : null;
  return value && isIP(value) ? value : null;
}

export function turnstileSettings(env: Record<string, string | undefined> = process.env) {
  const siteKey = env.POSADA_DIRECT_BOOKING_TURNSTILE_SITE_KEY?.trim();
  const secret = env.POSADA_DIRECT_BOOKING_TURNSTILE_SECRET?.trim();
  return siteKey && secret ? { siteKey, secret } : null;
}

export async function verifyTurnstile(
  token: FormDataEntryValue | null,
  ip: string | null,
  offer: string,
) {
  const settings = turnstileSettings();
  if (!settings) return true;
  if (typeof token !== "string" || !token || token.length > 2048) return false;

  // Bind retries to one offer. Siteverify still rejects reuse for a different booking.
  const id = createHash("sha256")
    .update(offer)
    .update(":")
    .update(token)
    .digest("hex")
    .slice(0, 32);
  const key = `${id.slice(0, 8)}-${id.slice(8, 12)}-4${id.slice(13, 16)}-8${id.slice(17, 20)}-${id.slice(20)}`;
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: new URLSearchParams({
        secret: settings.secret,
        response: token,
        idempotency_key: key,
        ...(ip ? { remoteip: ip } : {}),
      }),
      signal: AbortSignal.timeout(4500),
      cache: "no-store",
    });
    if (!response.ok) return false;
    const result: { success?: boolean; action?: string; hostname?: string } = await response.json();
    const hostname = process.env.POSADA_DIRECT_BOOKING_TURNSTILE_HOSTNAME;
    return (
      result.success === true &&
      result.action === "booking" &&
      (!hostname || result.hostname === hostname)
    );
  } catch {
    return false;
  }
}
