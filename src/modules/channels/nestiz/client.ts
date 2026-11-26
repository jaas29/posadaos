// Small Nestiz HTTP client: bearer auth, bounded timeouts, Idempotency-Key on POST, a shared
// in-process budget below Nestiz's 120 calls/minute, and Retry-After on 429. Response bodies
// are parsed as JSON; provider text is never logged or stored.
import { createHash } from "node:crypto";
import { otaRequest, type FetchLike, type HttpResult } from "../ota/http";
import { isTestKey } from "./config";

export const NESTIZ_CALLS_PER_MINUTE = 100; // stay under the documented 120/min per key

export interface NestizResponse {
  result: HttpResult;
  json: unknown;
}

export interface NestizClient {
  request(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    options?: { body?: unknown; idempotencyKey?: string; timeoutMs?: number },
  ): Promise<NestizResponse>;
}

/** Nestiz Idempotency-Key from our stable job key (UUID-like length, deterministic). */
export function idempotencyKeyFor(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 48);
}

export function createNestizClient(input: {
  baseUrl: string;
  apiKey: string;
  fetch?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  callsPerMinute?: number;
}): NestizClient {
  // Hard guard (defence in depth): a live key never leaves this process.
  if (!isTestKey(input.apiKey)) throw new Error("Nestiz: solo se permite una clave de prueba.");
  const fetchImpl: FetchLike = input.fetch ?? ((url, init) => fetch(url, init));
  const now = input.now ?? (() => Date.now());
  const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const limit = input.callsPerMinute ?? NESTIZ_CALLS_PER_MINUTE;
  const calls: number[] = [];

  async function budget() {
    for (;;) {
      const t = now();
      while (calls.length && t - calls[0]! >= 60_000) calls.shift();
      if (calls.length < limit) {
        calls.push(t);
        return;
      }
      await sleep(Math.min(5_000, 60_000 - (t - calls[0]!) + 10));
    }
  }

  return {
    async request(method, path, options = {}) {
      await budget();
      const headers: Record<string, string> = {
        Authorization: `Bearer ${input.apiKey}`,
        Accept: "application/json",
      };
      if (options.body !== undefined) headers["Content-Type"] = "application/json";
      if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
      const result = await otaRequest(
        fetchImpl,
        `${input.baseUrl}${path}`,
        {
          method,
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
        },
        options.timeoutMs,
      );
      let json: unknown = null;
      if (result.kind === "response" && result.body) {
        try {
          json = JSON.parse(result.body);
        } catch {
          json = null;
        }
      }
      return { result, json };
    },
  };
}

/** Nestiz error code from an error body ({ error: { code } }), or null. */
export function nestizErrorCode(json: unknown): string | null {
  if (json && typeof json === "object" && "error" in json) {
    const err = (json as { error: unknown }).error;
    if (err && typeof err === "object" && "code" in err) {
      const code = (err as { code: unknown }).code;
      return typeof code === "string" ? code.slice(0, 64) : null;
    }
  }
  return null;
}
