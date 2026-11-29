import type { PostgrestError } from "@supabase/supabase-js";
import type { FailedResult } from "@/contracts/result";
import { EMAIL_DAILY_CAP_TEXT } from "@/modules/email/config";
import { mapReservationError } from "@/modules/reservations";

const VALIDATION: Record<string, string> = {
  operation_invalid: "La operación no es válida. Recargue la página.",
  idempotency_key_invalid: "La solicitud no tiene un identificador válido. Recargue la página.",
  channel_invalid: "Seleccione un canal válido.",
  guest_required: "Seleccione un huésped.",
  guest_invalid: "El huésped no pertenece a este hotel.",
  stay_invalid: "La estadía no pertenece a este hotel.",
  stay_guest_mismatch: "El huésped no forma parte de esa estadía.",
  subject_too_long: "El asunto no puede superar 200 caracteres.",
  body_required: "Escriba el texto del borrador.",
  body_too_long: "El borrador no puede superar 10000 caracteres.",
  recipient_missing:
    "No hay una dirección de correo válida para responder: vincule un huésped con correo o espere un mensaje recibido. No se envió nada.",
  email_daily_cap: EMAIL_DAILY_CAP_TEXT,
  dispatch_invalid: "La configuración de envío no es válida. No se envió nada.",
};

const NOT_FOUND: Record<string, string> = {
  thread_not_found: "La conversación no existe.",
  draft_not_found: "El borrador no existe.",
};

/** Maps messaging errors (PT4xx contract); everything else follows the shared mapping. */
export function mapMessagingError(
  error: Pick<PostgrestError, "code" | "message" | "details" | "hint">,
): FailedResult {
  if (error.code === "PT404" && error.message in NOT_FOUND) {
    return { status: "not_found", code: error.message, message: NOT_FOUND[error.message]! };
  }
  if (error.code === "PT409" && error.message === "stale_revision") {
    return {
      status: "conflict",
      code: "stale_revision",
      message:
        "El borrador o la conversación cambió mientras la editaba. Revise la versión actual.",
    };
  }
  if (error.code === "PT409" && error.message === "draft_exists") {
    return {
      status: "conflict",
      code: "stale_revision",
      message:
        "Otra persona ya creó un borrador para esta conversación. Recargue la página para editarlo.",
    };
  }
  if (error.code === "PT409" && error.message === "draft_discarded") {
    return {
      status: "conflict",
      code: "stale_revision",
      message: "Este borrador fue descartado. Escriba uno nuevo.",
    };
  }
  if (error.code === "PT409" && error.message === "draft_sent") {
    return {
      status: "conflict",
      code: "stale_revision",
      message:
        "Este borrador ya se envió a la cola de correo. Escriba uno nuevo para otra respuesta.",
    };
  }
  if (error.code === "PT409" && error.message === "idempotency_key_reused") {
    return {
      status: "conflict",
      code: "idempotency_key_reused",
      message: "Esta solicitud ya se usó con datos diferentes. Recargue la página.",
    };
  }
  if (error.code === "PT403") {
    return {
      status: "denied",
      code: "permission_denied",
      message: "No tiene permiso para gestionar mensajes en este hotel.",
    };
  }
  if (error.code === "PT422" && error.details && error.details in VALIDATION) {
    return { status: "validation", code: error.details, message: VALIDATION[error.details]! };
  }
  // Never let an unknown messaging code read as a reservation/inventory outcome.
  if (error.code === "PT404") {
    return { status: "not_found", code: "thread_not_found", message: NOT_FOUND.thread_not_found! };
  }
  if (error.code === "PT409") {
    return {
      status: "conflict",
      code: "stale_revision",
      message: "Los datos cambiaron mientras los editaba. Recargue la página.",
    };
  }
  if (error.code === "PT422") {
    return {
      status: "validation",
      code: "invalid_input",
      message: "Revise los datos ingresados.",
    };
  }
  return mapReservationError(error);
}
