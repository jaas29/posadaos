// Explicit staff send on a Booking.com/Expedia conversation (user-scoped client; the SQL
// rechecks messages.send). Called only when the provider runtime is configured; otherwise the
// caller uses the messaging module's send, which records 'channel_unavailable'.
import { z } from "zod";
import type { FailedResult } from "@/contracts/result";
import { mapMessagingError } from "@/modules/messaging";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { OTA_PROVIDER_LABELS, isOtaProvider, type OtaProvider } from "./types";

export type OtaSendResult =
  | FailedResult
  | {
      status: "queued";
      provider: OtaProvider;
      messageId: string;
      replayed: boolean;
      message: string;
    }
  | {
      status: "provider_pending";
      code: "channel_unavailable";
      provider: OtaProvider;
      message: string;
    };

const resultSchema = z.object({
  outcome: z.enum(["queued", "channel_unavailable"]),
  channel: z.string(),
  message_id: z.string().optional(),
  replayed: z.boolean(),
});

export function otaQueuedMessage(provider: OtaProvider) {
  return `Mensaje en cola para ${OTA_PROVIDER_LABELS[provider]} mediante el simulador local (no es una conexión real). Se marcará «Enviado» solo cuando el simulador lo acepte.`;
}

export async function sendOtaDraft(
  client: AppSupabaseClient,
  propertyId: string,
  input: { idempotencyKey: string; draftId: string; expectedRevision: number },
): Promise<OtaSendResult> {
  const { data, error } = await client.rpc("ota_message_send", {
    p_property_id: propertyId,
    p_idempotency_key: input.idempotencyKey,
    p_draft_id: input.draftId,
    p_expected_revision: input.expectedRevision,
  });
  if (error) {
    if (error.code === "PT422" && error.details === "ota_conversation_required") {
      return {
        status: "validation",
        code: "ota_conversation_required",
        message:
          "Esta conversación todavía no existe en el canal: solo se puede responder a una conversación iniciada por el huésped en el portal. No se envió nada.",
      };
    }
    return mapMessagingError(error);
  }
  const parsed = resultSchema.safeParse(data);
  if (!parsed.success || !isOtaProvider(parsed.data.channel)) {
    return {
      status: "retryable_failure",
      code: "unexpected_response",
      message: "Respuesta inesperada del servidor. No se asumió ningún envío.",
      correlationId: crypto.randomUUID(),
    };
  }
  const provider = parsed.data.channel;
  if (parsed.data.outcome === "channel_unavailable") {
    return {
      status: "provider_pending",
      code: "channel_unavailable",
      provider,
      message: `${OTA_PROVIDER_LABELS[provider]} no tiene una cuenta habilitada en este hotel. El mensaje no se envió; el borrador se conserva.`,
    };
  }
  return {
    status: "queued",
    provider,
    messageId: parsed.data.message_id ?? "",
    replayed: parsed.data.replayed,
    message: otaQueuedMessage(provider),
  };
}
