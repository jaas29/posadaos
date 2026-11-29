// Spanish staff-facing text for e-mail delivery states. Codes come from the P13 job (worker
// outcome or park reason); provider text is never shown.

import { GMAIL_FROM_MISMATCH } from "./config";

export const EMAIL_DELIVERY_TEXT: Record<string, string> = {
  gmail_from_mismatch: GMAIL_FROM_MISMATCH,
  smtp_unreachable:
    "No se pudo conectar con el servidor de correo; se reintentará automáticamente.",
  smtp_temporary_failure:
    "El servidor de correo rechazó el envío temporalmente; se reintentará automáticamente.",
  smtp_auth_failed:
    "El servidor de correo rechazó las credenciales configuradas. El mensaje no se envió.",
  smtp_recipient_rejected: "El servidor de correo rechazó al destinatario. El mensaje no se envió.",
  smtp_message_rejected: "El servidor de correo rechazó el mensaje. No se envió.",
  smtp_rejected: "El servidor de correo rechazó el envío. El mensaje no se envió.",
  email_message_invalid: "El mensaje no es válido para enviarse por correo. No se envió.",
  email_payload_invalid: "El mensaje en cola no es válido. No se envió.",
  smtp_outcome_unknown:
    "No se pudo confirmar si el servidor de correo aceptó el mensaje. Requiere conciliación antes de reenviar.",
  handler_timeout:
    "El envío no terminó a tiempo; no se sabe si salió. Requiere conciliación antes de reenviar.",
  handler_exception:
    "El envío falló de forma inesperada; no se sabe si salió. Requiere conciliación antes de reenviar.",
  lease_expired_after_dispatch:
    "El trabajador se detuvo durante el envío; no se sabe si salió. Requiere conciliación.",
  prior_outcome_unknown_unsafe_adapter:
    "Un intento anterior tiene resultado desconocido; requiere conciliación antes de reenviar.",
  provider_unconfigured:
    "El correo no está configurado para este modo en el servidor de envío; el mensaje queda en espera sin enviarse.",
  capability_unsupported: "El canal configurado no admite este envío; queda en espera.",
};

export function emailDeliveryText(code: string | null, fallback: string | null): string | null {
  if (!code) return null;
  return EMAIL_DELIVERY_TEXT[code] ?? fallback ?? "Estado de envío pendiente de revisión.";
}
