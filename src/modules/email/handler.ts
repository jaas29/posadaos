// Worker inbound handler for verified e-mail events (P11). It hands the minimized, sanitized
// e-mail to the messaging module's idempotent intake, keyed by the job's stable idempotency
// key, so a retry, timeout or crash recovery never stores a second message.
import { z } from "zod";
import type { HandlerOutcome, InboundHandler, SqlQueryable } from "@/modules/channels";
import { emailSourceEventKey, ingestInboundEmail } from "@/modules/messaging/email-intake";

const normalizedSchema = z.object({
  message_id: z.string().min(3).max(300),
  in_reply_to: z.string().max(300).nullable(),
  references: z.array(z.string().max(300)).max(50),
  from_address: z.string().max(320),
  from_name: z.string().max(200).nullable(),
  subject: z.string().max(200).nullable(),
  text: z.string().max(20_000),
  occurred_at: z.string().nullable(),
  attachments: z
    .array(
      z.object({
        name: z.string().max(200),
        content_type: z.string().max(100).optional(),
        size_bytes: z.number().int().nonnegative().optional(),
      }),
    )
    .max(20),
});

export function createEmailInboundHandler(sql: SqlQueryable): InboundHandler {
  return async (job, ctx): Promise<HandlerOutcome> => {
    const parsed = normalizedSchema.safeParse(job.normalized);
    if (!parsed.success) return { kind: "terminal", code: "email_payload_invalid" };
    const result = await ingestInboundEmail(
      sql,
      job.propertyId,
      emailSourceEventKey(ctx.idempotencyKey),
      parsed.data,
    );
    switch (result.status) {
      case "ok":
        return { kind: "succeeded", externalRef: result.data.messageId };
      case "conflict":
        return { kind: "terminal", code: "email_message_conflict" };
      case "validation":
        return { kind: "terminal", code: "email_invalid" };
      default:
        return { kind: "retryable", code: "messaging_store_unavailable" };
    }
  };
}
