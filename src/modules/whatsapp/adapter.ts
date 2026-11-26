// WhatsApp Cloud API outbound adapter for the P13 worker (P12). Plain `fetch`, no SDK.
//
// Capability flags are honest: no idempotency key for the Cloud API send endpoint is known
// (none verified), so a repeat after an unknown outcome could deliver twice.
// `idempotentDelivery` is false and jobs are queued `reconcile_first`; the P13 recovery guard
// sends an unknown outcome to reconciliation instead of resending it.
//
// ASSUMED (not verified against current Meta docs; see docs/reports/P12.md):
//   * POST {base}/{version}/{phone-number-id}/messages with `Authorization: Bearer <token>`.
//   * Body {messaging_product:"whatsapp", recipient_type:"individual", to, type:"text",
//     text:{preview_url:false, body}} or type:"template" with template:{name, language:{code},
//     components:[{type:"body", parameters:[{type:"text", text}]}]}.
//   * Success: HTTP 200 with messages[0].id (the "wamid"); errors: {error:{code, ...}}.
//   * Error code 131047 = re-engagement window closed; 132000-132999 = template problems;
//     HTTP 429 / code 130429 / 131056 / 80007 = throttling.
// The adapter never stores or logs provider text; only stable codes leave this file.
import { z } from "zod";
import type {
  DispatchedJob,
  HandlerContext,
  HandlerOutcome,
  OutboundAdapter,
} from "@/modules/channels";
import { WHATSAPP_PROVIDER, WHATSAPP_SEND_KIND, type WhatsAppConfig } from "./config";

export const whatsappJobSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    message_id: z.uuid(),
    thread_id: z.uuid(),
    mode: z.enum(["local", "sandbox", "live"]),
    to: z.string().regex(/^[0-9]{5,32}$/),
    text: z.string().min(1).max(4096),
    window_expires_at: z.string().nullable(),
  }),
  z.object({
    type: z.literal("template"),
    message_id: z.uuid(),
    thread_id: z.uuid(),
    mode: z.enum(["local", "sandbox", "live"]),
    to: z.string().regex(/^[0-9]{5,32}$/),
    template: z.object({
      name: z.string().regex(/^[a-z0-9_]{1,512}$/),
      language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/),
      params: z.array(z.string().min(1).max(1000)).max(10),
    }),
  }),
]);
export type WhatsAppJob = z.infer<typeof whatsappJobSchema>;

/** Graph API request body for one job. Pure; used by tests. */
export function buildGraphMessage(job: WhatsAppJob): Record<string, unknown> {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to: job.to };
  if (job.type === "text") {
    return { ...base, type: "text", text: { preview_url: false, body: job.text } };
  }
  return {
    ...base,
    type: "template",
    template: {
      name: job.template.name,
      language: { code: job.template.language },
      ...(job.template.params.length
        ? {
            components: [
              {
                type: "body",
                parameters: job.template.params.map((text) => ({ type: "text", text })),
              },
            ],
          }
        : {}),
    },
  };
}

const THROTTLE_CODES = new Set([130429, 131056, 80007, 4, 613]);

/** Maps a Graph API HTTP response to a P13 outcome. Provider text never leaves here. */
export function classifyGraphResponse(status: number, body: unknown): HandlerOutcome {
  const obj = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (status >= 200 && status < 300) {
    const messages = Array.isArray(obj.messages) ? obj.messages : [];
    const first = messages[0] as Record<string, unknown> | undefined;
    const id = typeof first?.id === "string" ? first.id.trim() : "";
    // Accepted without an identifiable message: we cannot tell what happened.
    if (!id || id.length > 256) return { kind: "unknown", code: "whatsapp_response_unrecognized" };
    return { kind: "succeeded", externalRef: id };
  }
  const error = (obj.error && typeof obj.error === "object" ? obj.error : {}) as Record<
    string,
    unknown
  >;
  const code = typeof error.code === "number" ? error.code : null;
  if (status === 429 || (code !== null && THROTTLE_CODES.has(code))) {
    return { kind: "retryable", code: "whatsapp_rate_limited", retryAfterMs: 60_000 };
  }
  if (status === 401 || status === 403 || code === 190) {
    return { kind: "terminal", code: "whatsapp_auth_failed" };
  }
  if (code === 131047) return { kind: "terminal", code: "whatsapp_window_closed" };
  if (code !== null && code >= 132000 && code < 133000) {
    return { kind: "terminal", code: "whatsapp_template_rejected" };
  }
  if (status >= 500) {
    // The request reached the provider; it may or may not have been processed.
    return { kind: "unknown", code: "whatsapp_provider_error" };
  }
  return { kind: "terminal", code: "whatsapp_rejected" };
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface WhatsAppAdapterOptions {
  config: Extract<WhatsAppConfig, { state: "configured" }>;
  fetch?: FetchLike;
  now?: () => Date;
  /** Upper bound for one HTTP call; also bounded by the job lease. */
  timeoutMs?: number;
}

function preConnectFailure(error: unknown): boolean {
  // Errors raised before the request could be written (DNS, refused connection): nothing sent.
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  const code = typeof cause?.code === "string" ? cause.code : "";
  return ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"].includes(code);
}

export function createWhatsAppAdapter(options: WhatsAppAdapterOptions): OutboundAdapter {
  const { config } = options;
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const now = options.now ?? (() => new Date());
  const endpoint = `${config.graphBaseUrl}/${config.graphVersion}/${encodeURIComponent(config.accountRef)}/messages`;
  return {
    provider: WHATSAPP_PROVIDER,
    capabilities: { outboundKinds: new Set([WHATSAPP_SEND_KIND]), idempotentDelivery: false },
    async deliver(job: DispatchedJob, ctx: HandlerContext): Promise<HandlerOutcome> {
      if (job.kind !== WHATSAPP_SEND_KIND) {
        return { kind: "provider_unavailable", code: "capability_unsupported" };
      }
      if (job.accountRef !== config.accountRef) {
        return { kind: "provider_unavailable", code: "provider_unconfigured" };
      }
      const parsed = whatsappJobSchema.safeParse(job.normalized);
      if (!parsed.success) return { kind: "terminal", code: "whatsapp_payload_invalid" };
      // A job queued for another mode (e.g. a local rehearsal) is never delivered here.
      if (parsed.data.mode !== config.mode) {
        return { kind: "provider_unavailable", code: "provider_unconfigured" };
      }
      // Free-form text after the window closed would be rejected by the provider (assumed
      // rule); refuse it before calling the API so the outcome is explicit.
      if (parsed.data.type === "text") {
        const expires = parsed.data.window_expires_at
          ? Date.parse(parsed.data.window_expires_at)
          : NaN;
        if (!Number.isFinite(expires) || expires <= now().getTime()) {
          return { kind: "terminal", code: "whatsapp_window_closed" };
        }
      }
      const budget = Math.min(
        options.timeoutMs ?? 15_000,
        ctx.leaseExpiresAt.getTime() - now().getTime() - 1_000,
      );
      if (budget < 1_000) return { kind: "retryable", code: "lease_too_short" };
      let response: Response;
      try {
        response = await doFetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(buildGraphMessage(parsed.data)),
          signal: AbortSignal.timeout(budget),
          redirect: "error",
        });
      } catch (error) {
        return preConnectFailure(error)
          ? { kind: "retryable", code: "whatsapp_unreachable" }
          : { kind: "unknown", code: "whatsapp_outcome_unknown" };
      }
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return classifyGraphResponse(response.status, body);
    },
  };
}
