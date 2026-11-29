import { z } from "zod";
import type { Actor } from "@/contracts/access";
import type { OperationResult } from "@/contracts/result";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import {
  EMAIL_DAILY_CAP_TEXT,
  EMAIL_PROVIDER,
  EMAIL_SEND_KIND,
  emailSenderAllowed,
  GMAIL_FROM_MISMATCH,
  type EmailChannelConfig,
} from "./config";
import { emailDeliveryText } from "./status";

export const EMAIL_TEST_OWNER_ONLY = "Solo un propietario/a puede enviar un correo de prueba.";

const unavailable = "Active una cuenta de correo con la referencia configurada en el servidor.";
const invalidRecipient = "Ingrese una sola dirección de correo válida.";

export async function queueEmailTest(
  client: AppSupabaseClient,
  actor: Pick<Actor, "role" | "permissions"> & { property: Pick<Actor["property"], "id"> },
  config: EmailChannelConfig,
  input: { recipient: string; requestId: string },
): Promise<OperationResult<string>> {
  if (actor.role !== "owner" || !actor.permissions.has("integrations.manage")) {
    return { status: "denied", code: "permission_denied", message: EMAIL_TEST_OWNER_ONLY };
  }
  if (config.state !== "configured") {
    return { status: "provider_pending", code: "provider_unconfigured", message: config.message };
  }
  const recipient = input.recipient.trim();
  if (recipient && (recipient.length > 320 || !z.email().safeParse(recipient).success)) {
    return {
      status: "validation",
      code: "email_test_recipient_invalid",
      message: invalidRecipient,
      field: "recipient",
    };
  }
  if (!z.uuid().safeParse(input.requestId).success) {
    return {
      status: "validation",
      code: "dispatch_invalid",
      message: "Recargue la página e intente de nuevo.",
    };
  }

  const { data: account, error: accountError } = await client
    .from("channel_accounts")
    .select("address")
    .eq("property_id", actor.property.id)
    .eq("provider", EMAIL_PROVIDER)
    .eq("channel", "email")
    .eq("account_ref", config.accountRef)
    .eq("enabled", true)
    .maybeSingle();
  if (!accountError && !account?.address) {
    return { status: "provider_pending", code: "email_account_unavailable", message: unavailable };
  }
  if (account?.address && !emailSenderAllowed(config.smtp, account.address)) {
    return {
      status: "provider_pending",
      code: "gmail_from_mismatch",
      message: GMAIL_FROM_MISMATCH,
    };
  }

  if (!accountError) {
    const { data, error } = await client.rpc("queue_email_test", {
      p_property_id: actor.property.id,
      p_account_ref: config.accountRef,
      p_mode: config.mode,
      p_recipient: recipient,
      p_request_id: input.requestId,
    });
    if (!error && data) return { status: "ok", data };
    if (error?.code === "PT403") {
      return { status: "denied", code: "permission_denied", message: EMAIL_TEST_OWNER_ONLY };
    }
    if (error?.code === "PT422") {
      if (error.details === "email_daily_cap") {
        return { status: "validation", code: "email_daily_cap", message: EMAIL_DAILY_CAP_TEXT };
      }
      if (error.details === "email_account_unavailable") {
        return { status: "provider_pending", code: error.details, message: unavailable };
      }
      if (error.details === "email_test_recipient_invalid") {
        return {
          status: "validation",
          code: error.details,
          message: invalidRecipient,
          field: "recipient",
        };
      }
    }
  }
  return {
    status: "retryable_failure",
    code: "email_test_queue_unavailable",
    message: "No se pudo confirmar que el correo de prueba quedara en cola. Vuelva a intentar.",
    correlationId: input.requestId,
  };
}

export async function getLastEmailSend(client: AppSupabaseClient, propertyId: string) {
  const { data, error } = await client
    .from("channel_jobs")
    .select(
      "state, attempts, created_at, lease_expires_at, last_error_code, park_reason, causation_id",
    )
    .eq("property_id", propertyId)
    .eq("direction", "outbound")
    .eq("provider", EMAIL_PROVIDER)
    .eq("kind", EMAIL_SEND_KIND)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return { message: "No se pudo consultar el último envío.", pending: false };
  if (!data) return { message: "Aún no hay envíos de correo.", pending: false };

  const prefix = data.causation_id === "email-test" ? "Correo de prueba" : "Correo";
  const detail = emailDeliveryText(data.last_error_code ?? data.park_reason, null);
  const now = Date.now();
  const unclaimed =
    data.state === "pending" ||
    (data.state === "leased" && data.lease_expires_at && Date.parse(data.lease_expires_at) <= now);
  if (unclaimed && data.attempts === 0 && now - Date.parse(data.created_at) >= 180_000) {
    return {
      message: `${prefix} en cola: el procesador en segundo plano no está activo.`,
      pending: true,
    };
  }
  switch (data.state) {
    case "pending":
      return { message: `${prefix} en cola.${detail ? ` ${detail}` : ""}`, pending: true };
    case "leased":
      return { message: `${prefix} en proceso.`, pending: true };
    case "succeeded":
      return {
        message: `${prefix} enviado. El servidor de correo aceptó el mensaje.`,
        pending: false,
      };
    case "parked":
    case "needs_reconciliation":
      return { message: detail ?? `${prefix} pendiente de revisión.`, pending: false };
    default:
      return {
        message: detail ?? `${prefix} no enviado. Revise la cola de envíos.`,
        pending: false,
      };
  }
}
