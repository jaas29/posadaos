// HTTP helpers shared by the OTA adapters: bounded timeouts and a conservative mapping from a
// response to a P13 handler outcome. Provider/exception text is never returned or stored.
import type { HandlerOutcome } from "../types";

export type FetchLike = (
  input: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{
  status: number;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
}>;

export type HttpResult =
  | { kind: "response"; status: number; body: string; retryAfterMs: number | null }
  | { kind: "timeout" }
  | { kind: "network_error" };

export const DEFAULT_TIMEOUT_MS = 15_000;

export async function otaRequest(
  fetchImpl: FetchLike,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<HttpResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    const body = await res.text();
    const retryAfter = Number(res.headers.get("retry-after"));
    return {
      kind: "response",
      status: res.status,
      body,
      retryAfterMs: Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter * 1000 : null,
    };
  } catch {
    return controller.signal.aborted ? { kind: "timeout" } : { kind: "network_error" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Maps a transport result to an outcome. `idempotent` = repeating the request has the same
 * effect (full-state ARI snapshots), so a 5xx may be retried; otherwise a 5xx or a lost
 * response may already have taken effect and must be reconciled.
 */
export function classifyHttp(
  result: HttpResult,
  options: { idempotent: boolean },
): HandlerOutcome | "ok" {
  if (result.kind === "timeout") return { kind: "unknown", code: "provider_timeout" };
  // The request may have reached the provider; P13 resends only idempotent jobs.
  if (result.kind === "network_error") return { kind: "unknown", code: "provider_connection_lost" };
  const { status } = result;
  if (status >= 200 && status < 300) return "ok";
  if (status === 429) {
    return {
      kind: "retryable",
      code: "provider_rate_limited",
      retryAfterMs: result.retryAfterMs ?? undefined,
    };
  }
  if (status === 401 || status === 403) return { kind: "terminal", code: "provider_auth_rejected" };
  if (status >= 500) {
    return options.idempotent
      ? {
          kind: "retryable",
          code: "provider_unavailable_5xx",
          retryAfterMs: result.retryAfterMs ?? undefined,
        }
      : { kind: "unknown", code: "provider_error_5xx" };
  }
  return { kind: "terminal", code: "provider_rejected" };
}

/** Lease-aware timeout: finish well before the lease deadline. */
export function timeoutFor(leaseExpiresAt: Date, now = Date.now()): number {
  return Math.max(1_000, Math.min(DEFAULT_TIMEOUT_MS, leaseExpiresAt.getTime() - now - 5_000));
}
