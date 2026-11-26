// Spanish staff-facing text for WhatsApp delivery states and send outcomes. Codes come from
// the P13 job (worker outcome or park reason) or from a status webhook; provider text is
// shown only as the bounded error title Meta attached to a failed status.

export const WHATSAPP_DELIVERY_TEXT: Record<string, string> = {
  whatsapp_unreachable:
    "No se pudo conectar con la API de WhatsApp; se reintentará automáticamente.",
  whatsapp_rate_limited:
    "WhatsApp limitó temporalmente los envíos; se reintentará automáticamente.",
  whatsapp_auth_failed: "WhatsApp rechazó las credenciales configuradas. El mensaje no se envió.",
  whatsapp_window_closed:
    "La ventana de atención de 24 horas ya cerró; WhatsApp solo admite una plantilla aprobada. El mensaje no se envió.",
  whatsapp_template_rejected:
    "WhatsApp rechazó la plantilla (nombre, idioma o parámetros). El mensaje no se envió.",
  whatsapp_rejected: "WhatsApp rechazó el mensaje. No se envió.",
  whatsapp_payload_invalid: "El mensaje en cola no es válido. No se envió.",
  whatsapp_response_unrecognized:
    "WhatsApp respondió sin identificar el mensaje; no se sabe si salió. Requiere conciliación antes de reenviar.",
  whatsapp_provider_error:
    "WhatsApp devolvió un error interno; no se sabe si el mensaje salió. Requiere conciliación antes de reenviar.",
  whatsapp_outcome_unknown:
    "No se pudo confirmar si WhatsApp aceptó el mensaje. Requiere conciliación antes de reenviar.",
  handler_timeout:
    "El envío no terminó a tiempo; no se sabe si salió. Requiere conciliación antes de reenviar.",
  handler_exception:
    "El envío falló de forma inesperada; no se sabe si salió. Requiere conciliación antes de reenviar.",
  lease_expired_after_dispatch:
    "El trabajador se detuvo durante el envío; no se sabe si salió. Requiere conciliación.",
  prior_outcome_unknown_unsafe_adapter:
    "Un intento anterior tiene resultado desconocido; requiere conciliación antes de reenviar.",
  provider_unconfigured:
    "WhatsApp no está configurado para este modo en el servidor de envío; el mensaje queda en espera sin enviarse.",
  capability_unsupported: "El canal configurado no admite este envío; queda en espera.",
};

export function whatsappDeliveryText(code: string | null, fallback: string | null): string | null {
  if (!code) return null;
  if (WHATSAPP_DELIVERY_TEXT[code]) return WHATSAPP_DELIVERY_TEXT[code];
  // Failed status webhook: whatsapp_<provider code>, with the provider's short title.
  if (/^whatsapp_[0-9]{1,10}$/.test(code)) {
    return `WhatsApp informó que el mensaje falló (código ${code.slice(9)})${fallback ? `: ${fallback}` : ""}.`;
  }
  return fallback ?? "Estado de envío pendiente de revisión.";
}

/** Spanish text for the explicit non-send outcomes of a WhatsApp send. */
export function whatsappNotSentText(
  code: "template_required" | "recipient_unknown",
  windowExpiresAt: string | null,
): string {
  if (code === "recipient_unknown") {
    return "Esta conversación no tiene un número de WhatsApp recibido del huésped, así que no hay a quién enviar. No se envió nada; el borrador se conserva.";
  }
  return windowExpiresAt
    ? "La ventana de atención de 24 horas desde el último mensaje del huésped ya cerró. WhatsApp solo admite una plantilla aprobada: elija una plantilla y vuelva a enviar. No se envió nada; el borrador se conserva."
    : "El huésped todavía no ha escrito por WhatsApp en esta conversación, así que no hay ventana de atención abierta. Elija una plantilla aprobada. No se envió nada; el borrador se conserva.";
}
