// Channel identifiers supported by the conversation model. Supporting an identifier does
// NOT mean the channel is configured: P10 ships no provider adapter, so every channel is
// unavailable for sending and receiving until P11/P12/P14/P15 integrate one.

import { outboundProvidersDisabled } from "@/platform/demo-mode";

export const CHANNELS = ["email", "whatsapp", "booking", "expedia"] as const;
export type Channel = (typeof CHANNELS)[number];

export const CHANNEL_LABELS: Record<Channel, string> = {
  email: "Correo electrónico",
  whatsapp: "WhatsApp",
  booking: "Booking.com",
  expedia: "Expedia",
};

export function isChannel(value: unknown): value is Channel {
  return typeof value === "string" && (CHANNELS as readonly string[]).includes(value);
}

export type ChannelAvailability =
  | { channel: Channel; state: "unavailable"; message: string }
  | { channel: Channel; state: "configured" };

/**
 * A provider adapter that can deliver one staff-approved draft. P10 defines the shape only;
 * an implementation must record outbound state through the coordinator-approved outbox
 * (P13) rather than claiming delivery synchronously.
 */
export interface ChannelSender {
  readonly channel: Channel;
}

/** P10 registers no sender for any channel. */
const SENDERS: Partial<Record<Channel, ChannelSender>> = {};

export function resolveChannelSender(channel: Channel): ChannelSender | null {
  // Demo installations never reach a provider, even if a sender is registered later.
  if (outboundProvidersDisabled()) return null;
  return SENDERS[channel] ?? null;
}

export function unavailableMessage(channel: Channel): string {
  if (outboundProvidersDisabled()) {
    return `Modo demostración: ${CHANNEL_LABELS[channel]} está desactivado y no se envía nada fuera de la aplicación. El borrador se conserva.`;
  }
  return `${CHANNEL_LABELS[channel]} no está conectado en esta instalación. El mensaje no se envió; el borrador se conserva.`;
}

export function channelAvailability(channel: Channel): ChannelAvailability {
  return resolveChannelSender(channel)
    ? { channel, state: "configured" }
    : { channel, state: "unavailable", message: unavailableMessage(channel) };
}

export const DELIVERY_STATES = [
  "received",
  "queued",
  "sent",
  "delivered",
  "read",
  "failed",
] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

export const DELIVERY_LABELS: Record<DeliveryState, string> = {
  received: "Recibido",
  queued: "En cola",
  sent: "Enviado",
  delivered: "Entregado",
  read: "Leído",
  failed: "Falló",
};
