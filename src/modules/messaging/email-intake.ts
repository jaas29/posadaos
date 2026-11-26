// Trusted e-mail intake (P11): the public messaging operation behind the worker's inbound
// handler. It runs over the worker's trusted database connection (not a staff session) and
// calls private.messaging_ingest_email, which is idempotent by `sourceEventKey` and by the
// provider Message-ID, matches the thread inside one property, and never links a guest.
import { createHash } from "node:crypto";
import type { OperationResult } from "@/contracts/result";
import type { SqlQueryable } from "@/modules/channels";

export interface InboundEmailInput {
  message_id: string;
  in_reply_to: string | null;
  references: string[];
  from_address: string;
  from_name: string | null;
  subject: string | null;
  /** Plain text only (HTML already converted by the e-mail adapter). Untrusted. */
  text: string;
  occurred_at: string | null;
  attachments: { name: string; content_type?: string; size_bytes?: number }[];
}

export interface EmailIntakeResult {
  messageId: string;
  threadId: string;
  replayed: boolean;
  matched: "existing_thread" | "new_thread";
}

/** Stable message source key (8..300 chars) derived from the job's idempotency key. */
export function emailSourceEventKey(idempotencyKey: string): string {
  return `email:${createHash("sha256").update(idempotencyKey).digest("hex")}`;
}

export async function ingestInboundEmail(
  sql: SqlQueryable,
  propertyId: string,
  sourceEventKey: string,
  email: InboundEmailInput,
): Promise<OperationResult<EmailIntakeResult>> {
  try {
    const { rows } = await sql.query(
      "select private.messaging_ingest_email($1::uuid, $2, $3::jsonb) as r",
      [propertyId, sourceEventKey, JSON.stringify(email)],
    );
    const r = (rows[0] as { r?: Record<string, unknown> } | undefined)?.r;
    if (!r || typeof r.message_id !== "string" || typeof r.thread_id !== "string") {
      return {
        status: "retryable_failure",
        code: "unexpected_response",
        message: "Respuesta inesperada al registrar el correo.",
        correlationId: sourceEventKey,
      };
    }
    return {
      status: "ok",
      data: {
        messageId: r.message_id,
        threadId: r.thread_id,
        replayed: r.replayed === true,
        matched: r.matched === "existing_thread" ? "existing_thread" : "new_thread",
      },
    };
  } catch (error) {
    const e = error as { code?: string; message?: string; detail?: string };
    if (e?.code === "PT409") {
      return {
        status: "conflict",
        code: "idempotency_key_reused",
        message: "El correo ya se registró con otro contenido; no se aplicó.",
      };
    }
    if (e?.code === "PT422" || e?.code === "22007" || e?.code === "22008") {
      return {
        status: "validation",
        code: e.detail ?? "email_invalid",
        message: "El correo recibido no cumple los límites de mensajes.",
      };
    }
    return {
      status: "retryable_failure",
      code: "messaging_store_unavailable",
      message: "No se pudo registrar el correo; se reintentará.",
      correlationId: sourceEventKey,
    };
  }
}
