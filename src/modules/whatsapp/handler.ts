// Worker inbound handlers for verified WhatsApp webhook items (P12). Each hands minimized data
// to an idempotent messaging operation keyed by the job's stable idempotency key, so a retry,
// timeout or crash recovery never stores a second message or regresses a delivery state.
import { z } from "zod";
import type { HandlerOutcome, InboundHandler, SqlQueryable } from "@/modules/channels";
import {
  applyWhatsAppStatus,
  ingestInboundWhatsApp,
  whatsappSourceEventKey,
} from "@/modules/messaging/whatsapp-intake";
import { KIND_MESSAGE_RECEIVED, KIND_MESSAGE_STATUS } from "./webhook";

const receivedSchema = z.object({
  wamid: z.string().min(1).max(300),
  wa_id: z.string().regex(/^[0-9]{5,32}$/),
  profile_name: z.string().max(200).nullable(),
  body: z.string().min(1).max(20_000),
  attachments: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        content_type: z.string().max(100).optional(),
        provider_ref: z.string().max(300).optional(),
      }),
    )
    .max(20),
  occurred_at: z.string().nullable(),
});

const statusSchema = z.object({
  wamid: z.string().min(1).max(300),
  status: z.string().min(1).max(40),
  errors: z.array(z.object({ code: z.string().max(40), title: z.string().nullable() })).max(5),
});

/**
 * A status can arrive before the worker recorded the acceptance of our send (the webhook and
 * the job finish race). Unknown message IDs are retried a few times, then ignored: a status for
 * a message this installation never sent (e.g. from another client) must not stay in error.
 */
const UNKNOWN_STATUS_ATTEMPTS = 3;

export function createWhatsAppInboundHandlers(sql: SqlQueryable): Record<string, InboundHandler> {
  const received: InboundHandler = async (job, ctx): Promise<HandlerOutcome> => {
    const parsed = receivedSchema.safeParse(job.normalized);
    if (!parsed.success) return { kind: "terminal", code: "whatsapp_payload_invalid" };
    const result = await ingestInboundWhatsApp(
      sql,
      job.propertyId,
      whatsappSourceEventKey(ctx.idempotencyKey),
      parsed.data,
    );
    switch (result.status) {
      case "ok":
        return { kind: "succeeded", externalRef: result.data.messageId };
      case "conflict":
        return { kind: "terminal", code: "whatsapp_message_conflict" };
      case "validation":
        return { kind: "terminal", code: "whatsapp_invalid" };
      default:
        return { kind: "retryable", code: "messaging_store_unavailable" };
    }
  };

  const status: InboundHandler = async (job, ctx): Promise<HandlerOutcome> => {
    const parsed = statusSchema.safeParse(job.normalized);
    if (!parsed.success) return { kind: "terminal", code: "whatsapp_payload_invalid" };
    const error = parsed.data.errors[0] ?? null;
    const result = await applyWhatsAppStatus(sql, job.propertyId, {
      wamid: parsed.data.wamid,
      status: parsed.data.status,
      errorCode: error ? `whatsapp_${error.code}` : null,
      errorDetail: error?.title ? error.title.slice(0, 300) : null,
    });
    if (result.status === "validation") return { kind: "terminal", code: "whatsapp_invalid" };
    if (result.status !== "ok") return { kind: "retryable", code: "messaging_store_unavailable" };
    if (!result.data.found && ctx.attempt < UNKNOWN_STATUS_ATTEMPTS) {
      return { kind: "retryable", code: "whatsapp_status_message_unknown", retryAfterMs: 5_000 };
    }
    return { kind: "succeeded", externalRef: result.data.messageId };
  };

  return { [KIND_MESSAGE_RECEIVED]: received, [KIND_MESSAGE_STATUS]: status };
}
