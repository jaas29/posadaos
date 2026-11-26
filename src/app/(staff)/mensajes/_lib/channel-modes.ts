import "server-only";
import type { Actor } from "@/contracts/access";
import {
  EMAIL_MODE_LABELS,
  EMAIL_PROVIDER,
  emailDispatch,
  readEmailConfig,
  type EmailMode,
} from "@/modules/email/config";
import { CHANNELS, unavailableMessage, type Channel } from "@/modules/messaging";
import {
  WHATSAPP_MODE_LABELS,
  WHATSAPP_PROVIDER,
  readWhatsAppConfig,
  whatsappDispatch,
} from "@/modules/whatsapp/config";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { RUNTIME_MODE_LABEL, isOtaProvider, readOtaRuntime } from "@/modules/channels/ota";
import type { WhatsAppTemplateOption } from "./forms";

/** Visible delivery mode: e-mail/WhatsApp modes, or the OTA local simulator (P14/P15). */
export type ChannelRuntimeMode = EmailMode | "simulator";

/** What staff see per channel: a distinct mode, or why it is not configured. */
export type ChannelMode =
  | { channel: Channel; state: "configured"; mode: ChannelRuntimeMode }
  | { channel: Channel; state: "unconfigured"; message: string };

/**
 * E-mail is configured only when the server transport is configured AND this property has the
 * matching enabled account (non-secret trusted configuration). WhatsApp (P12) follows the same
 * rule. Booking.com and Expedia have no adapter.
 */
export async function loadChannelModes(
  client: AppSupabaseClient,
  actor: Actor,
): Promise<Record<Channel, ChannelMode>> {
  const config = readEmailConfig();
  let email: ChannelMode;
  if (config.state !== "configured") {
    email = { channel: "email", state: "unconfigured", message: config.message };
  } else {
    const { data, error } = await client
      .from("channel_accounts")
      .select("account_ref")
      .eq("property_id", actor.property.id)
      .eq("channel", "email")
      .eq("provider", EMAIL_PROVIDER)
      .eq("account_ref", config.accountRef)
      .eq("enabled", true)
      .maybeSingle();
    email =
      !error && data
        ? { channel: "email", state: "configured", mode: config.mode }
        : {
            channel: "email",
            state: "unconfigured",
            message: error
              ? "No se pudo leer la configuración del correo; no se enviará nada."
              : "Este hotel no tiene una cuenta de correo configurada. Los mensajes no se envían; los borradores se conservan.",
          };
  }
  const [whatsapp, booking, expedia] = await Promise.all([
    loadWhatsAppMode(client, actor),
    loadOtaMode(client, actor, "booking"),
    loadOtaMode(client, actor, "expedia"),
  ]);
  const ota: Partial<Record<Channel, ChannelMode>> = { booking, expedia };
  return Object.fromEntries(
    CHANNELS.map((c): [Channel, ChannelMode] => [
      c,
      c === "email"
        ? email
        : c === "whatsapp"
          ? whatsapp
          : isOtaProvider(c)
            ? ota[c]!
            : { channel: c, state: "unconfigured", message: unavailableMessage(c) },
    ]),
  ) as Record<Channel, ChannelMode>;
}

/** Booking.com/Expedia (P14/P15): the local simulator only, and only with an enabled account. */
async function loadOtaMode(
  client: AppSupabaseClient,
  actor: Actor,
  channel: "booking" | "expedia",
): Promise<ChannelMode> {
  const runtime = readOtaRuntime(channel);
  if (runtime.state !== "configured") {
    return { channel, state: "unconfigured", message: runtime.message };
  }
  const { data, error } = await client
    .from("channel_accounts")
    .select("account_ref")
    .eq("property_id", actor.property.id)
    .eq("channel", channel)
    .eq("provider", channel)
    .eq("enabled", true)
    .maybeSingle();
  return !error && data
    ? { channel, state: "configured", mode: "simulator" }
    : { channel, state: "unconfigured", message: unavailableMessage(channel) };
}

async function loadWhatsAppMode(client: AppSupabaseClient, actor: Actor): Promise<ChannelMode> {
  const config = readWhatsAppConfig();
  if (config.state !== "configured") {
    return { channel: "whatsapp", state: "unconfigured", message: config.message };
  }
  const { data, error } = await client
    .from("channel_accounts")
    .select("account_ref")
    .eq("property_id", actor.property.id)
    .eq("channel", "whatsapp")
    .eq("provider", WHATSAPP_PROVIDER)
    .eq("account_ref", config.accountRef)
    .eq("enabled", true)
    .maybeSingle();
  return !error && data
    ? { channel: "whatsapp", state: "configured", mode: config.mode }
    : {
        channel: "whatsapp",
        state: "unconfigured",
        message: error
          ? "No se pudo leer la configuración de WhatsApp; no se enviará nada."
          : "Este hotel no tiene una cuenta de WhatsApp configurada. Los mensajes no se envían; los borradores se conservan.",
      };
}

/** Staff-visible label of a configured channel mode. */
export function modeLabel(channel: Channel, mode: ChannelRuntimeMode): string {
  if (mode === "simulator") return RUNTIME_MODE_LABEL;
  return channel === "whatsapp" ? WHATSAPP_MODE_LABELS[mode] : EMAIL_MODE_LABELS[mode];
}

/** Approved templates registered for this property (RLS: messages.view). */
export async function loadWhatsAppTemplates(
  client: AppSupabaseClient,
  actor: Actor,
): Promise<WhatsAppTemplateOption[]> {
  const { data, error } = await client
    .from("whatsapp_templates")
    .select("id, name, language_code, body_preview, param_count")
    .eq("property_id", actor.property.id)
    .eq("status", "approved")
    .order("name")
    .limit(50);
  if (error || !data) return [];
  return data.map((t) => ({
    id: t.id,
    name: t.name,
    languageCode: t.language_code,
    bodyPreview: t.body_preview,
    paramCount: t.param_count,
  }));
}

/** WhatsApp dispatch for the send boundary (null = WhatsApp unavailable). */
export function serverWhatsAppDispatch() {
  return whatsappDispatch(readWhatsAppConfig());
}

/** Dispatch configuration handed to the send boundary (null = e-mail unavailable). */
export function serverEmailDispatch() {
  return emailDispatch(readEmailConfig());
}

/**
 * P12: the 24-hour customer-service window (ASSUMED rule) from the guest's last message, as the
 * database measures it (provider time, never later than the recorded time). Display only: the
 * send boundary re-checks it in the database.
 */
export function whatsappWindow(
  messages: { direction: string; providerOccurredAt: string | null; recordedAt: string }[],
  now: Date = new Date(),
): { windowExpires: number | null; windowOpen: boolean } {
  const last = messages
    .filter((m) => m.direction === "inbound")
    .map((m) =>
      Math.min(Date.parse(m.providerOccurredAt ?? m.recordedAt), Date.parse(m.recordedAt)),
    )
    .reduce((a, b) => Math.max(a, b), Number.NEGATIVE_INFINITY);
  const windowExpires = Number.isFinite(last) ? last + 24 * 3600 * 1000 : null;
  return { windowExpires, windowOpen: windowExpires !== null && windowExpires > now.getTime() };
}
