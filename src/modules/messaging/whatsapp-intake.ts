// Trusted WhatsApp intake (P12): the public messaging operations behind the worker's WhatsApp
// inbound handlers. They run over the worker's trusted database connection (not a staff
// session).
//   * ingestInboundWhatsApp → private.ingest_message_event: idempotent by the source event key
//     and by the provider message ID; the thread is keyed by the guest's WhatsApp ID within one
//     property and is created UNLINKED (a phone number never links a guest automatically).
//   * applyWhatsAppStatus → private.whatsapp_apply_status: forward-only delivery state.
import { createHash } from "node:crypto";
import type { OperationResult } from "@/contracts/result";
import type { SqlQueryable } from "@/modules/channels";

export interface InboundWhatsAppInput {
  wamid: string;
  wa_id: string;
  profile_name: string | null;
  /** Plain text or a Spanish placeholder for media/unsupported types. Untrusted. */
  body: string;
  attachments: { name: string; content_type?: string; provider_ref?: string }[];
  occurred_at: string | null;
}

/** Stable message source key (8..300 chars) derived from the job's idempotency key. */
export function whatsappSourceEventKey(idempotencyKey: string): string {
  return `whatsapp:${createHash("sha256").update(idempotencyKey).digest("hex")}`;
}

function failure(error: unknown, ref: string, what: string): OperationResult<never> {
  const e = error as { code?: string; detail?: string };
  if (e?.code === "PT409") {
    return {
      status: "conflict",
      code: "idempotency_key_reused",
      message: `El ${what} ya se registró con otro contenido; no se aplicó.`,
    };
  }
  if (e?.code === "PT422" || e?.code === "22007" || e?.code === "22008") {
    return {
      status: "validation",
      code: e.detail ?? "whatsapp_invalid",
      message: `El ${what} recibido no cumple los límites de mensajes.`,
    };
  }
  return {
    status: "retryable_failure",
    code: "messaging_store_unavailable",
    message: `No se pudo registrar el ${what}; se reintentará.`,
    correlationId: ref,
  };
}

export async function ingestInboundWhatsApp(
  sql: SqlQueryable,
  propertyId: string,
  sourceEventKey: string,
  message: InboundWhatsAppInput,
): Promise<OperationResult<{ messageId: string; threadId: string; replayed: boolean }>> {
  try {
    const { rows } = await sql.query(
      `select private.ingest_message_event($1::uuid, 'whatsapp', $2, $3, $4, $5, $6, $7, $8::jsonb,
         $9::timestamptz) as r`,
      [
        propertyId,
        sourceEventKey,
        message.wa_id,
        message.wamid,
        message.body,
        message.profile_name,
        `+${message.wa_id}`,
        JSON.stringify(message.attachments),
        message.occurred_at,
      ],
    );
    const r = (rows[0] as { r?: Record<string, unknown> } | undefined)?.r;
    if (!r || typeof r.message_id !== "string" || typeof r.thread_id !== "string") {
      return failure(null, sourceEventKey, "mensaje de WhatsApp");
    }
    return {
      status: "ok",
      data: { messageId: r.message_id, threadId: r.thread_id, replayed: r.replayed === true },
    };
  } catch (error) {
    return failure(error, sourceEventKey, "mensaje de WhatsApp");
  }
}

export async function applyWhatsAppStatus(
  sql: SqlQueryable,
  propertyId: string,
  status: {
    wamid: string;
    status: string;
    errorCode: string | null;
    errorDetail: string | null;
  },
): Promise<OperationResult<{ found: boolean; applied: boolean; messageId: string | null }>> {
  try {
    const { rows } = await sql.query(
      "select private.whatsapp_apply_status($1::uuid, $2, $3, $4, $5) as r",
      [propertyId, status.wamid, status.status, status.errorCode, status.errorDetail],
    );
    const r = (rows[0] as { r?: Record<string, unknown> } | undefined)?.r;
    if (!r) return failure(null, status.wamid, "estado de WhatsApp");
    return {
      status: "ok",
      data: {
        found: r.found === true,
        applied: r.applied === true,
        messageId: typeof r.message_id === "string" ? r.message_id : null,
      },
    };
  } catch (error) {
    return failure(error, status.wamid, "estado de WhatsApp");
  }
}
