// WhatsApp Cloud API configuration (P12). Secrets come only from server environment variables
// and are never stored in the database, logged or sent to the browser. No WhatsApp Business
// account exists yet (gate G-MSG), so the default is "unconfigured", never a pretend success.
//
// Modes are visibly distinct (same convention as P11 e-mail):
//   local   — the Graph API base URL is a loopback fake; nothing reaches Meta.
//   sandbox — Meta's real Graph API with a test number; not allowed when POSADA_ENV_MODE=live.
//   live    — real guest delivery; only with POSADA_ENV_MODE=live and HTTPS.
// Demo installations (POSADA_DEMO_MODE=1) are always unconfigured for WhatsApp.
//
// API details marked ASSUMED are not verified against current Meta documentation (see
// docs/reports/P12.md "Verified vs assumed").
import { outboundProvidersDisabled } from "@/platform/demo-mode";

export const WHATSAPP_PROVIDER = "whatsapp";
export const WHATSAPP_SEND_KIND = "message.send";

/** ASSUMED: public Graph API host for the Cloud API. */
export const DEFAULT_GRAPH_BASE_URL = "https://graph.facebook.com";
/** ASSUMED: a Graph API version string; the owner must pin a version their app supports. */
export const DEFAULT_GRAPH_VERSION = "v21.0";

export const WHATSAPP_MODES = ["local", "sandbox", "live"] as const;
export type WhatsAppMode = (typeof WHATSAPP_MODES)[number];

export const WHATSAPP_MODE_LABELS: Record<WhatsAppMode, string> = {
  local: "local (API de prueba en este equipo; no llega a Meta)",
  sandbox: "sandbox (número de prueba de Meta)",
  live: "en vivo",
};

export type WhatsAppUnconfiguredReason = "not_set" | "invalid" | "demo_mode";

export type WhatsAppConfig =
  | {
      state: "configured";
      mode: WhatsAppMode;
      /** Cloud API phone-number ID (non-secret); must match an enabled channel_accounts row. */
      accountRef: string;
      accessToken: string;
      appSecret: string;
      verifyToken: string;
      graphBaseUrl: string;
      graphVersion: string;
    }
  | { state: "unconfigured"; reason: WhatsAppUnconfiguredReason; message: string };

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const PHONE_NUMBER_ID = /^[0-9]{5,32}$/;
export const MIN_APP_SECRET_LENGTH = 16;

function unconfigured(
  reason: WhatsAppUnconfiguredReason,
  detail?: string,
): Extract<WhatsAppConfig, { state: "unconfigured" }> {
  const message =
    reason === "demo_mode"
      ? "Modo demostración: WhatsApp está desactivado y no se envía ni recibe nada."
      : reason === "not_set"
        ? "WhatsApp no está configurado en esta instalación. Los mensajes no se envían; los borradores se conservan."
        : `La configuración de WhatsApp no es válida (${detail}). No se envía ni recibe nada hasta corregirla.`;
  return { state: "unconfigured", reason, message };
}

/** Reads and validates the WhatsApp settings. Never returns credentials in messages. */
export function readWhatsAppConfig(
  env: Record<string, string | undefined> = process.env,
): WhatsAppConfig {
  if (outboundProvidersDisabled(env)) return unconfigured("demo_mode");
  const rawMode = env.POSADA_WHATSAPP_MODE?.trim();
  if (!rawMode) return unconfigured("not_set");
  if (!(WHATSAPP_MODES as readonly string[]).includes(rawMode)) {
    return unconfigured("invalid", "POSADA_WHATSAPP_MODE debe ser local, sandbox o live");
  }
  const mode = rawMode as WhatsAppMode;
  const envMode = env.POSADA_ENV_MODE?.trim() || "local";
  const accountRef = env.POSADA_WHATSAPP_ACCOUNT_REF?.trim() ?? "";
  if (!PHONE_NUMBER_ID.test(accountRef)) {
    return unconfigured("invalid", "POSADA_WHATSAPP_ACCOUNT_REF falta o no es un ID numérico");
  }
  const accessToken = env.POSADA_WHATSAPP_ACCESS_TOKEN?.trim() ?? "";
  const appSecret = env.POSADA_WHATSAPP_APP_SECRET?.trim() ?? "";
  const verifyToken = env.POSADA_WHATSAPP_VERIFY_TOKEN?.trim() ?? "";
  if (!accessToken) return unconfigured("invalid", "falta POSADA_WHATSAPP_ACCESS_TOKEN");
  if (appSecret.length < MIN_APP_SECRET_LENGTH) {
    return unconfigured(
      "invalid",
      `POSADA_WHATSAPP_APP_SECRET debe tener al menos ${MIN_APP_SECRET_LENGTH} caracteres`,
    );
  }
  if (verifyToken.length < 8) {
    return unconfigured("invalid", "POSADA_WHATSAPP_VERIFY_TOKEN debe tener al menos 8 caracteres");
  }
  const graphBaseUrl = (
    env.POSADA_WHATSAPP_GRAPH_BASE_URL?.trim() || DEFAULT_GRAPH_BASE_URL
  ).replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(graphBaseUrl);
  } catch {
    return unconfigured("invalid", "POSADA_WHATSAPP_GRAPH_BASE_URL no es una URL");
  }
  const graphVersion = env.POSADA_WHATSAPP_GRAPH_VERSION?.trim() || DEFAULT_GRAPH_VERSION;
  if (!/^v[0-9]{1,3}\.[0-9]{1,3}$/.test(graphVersion)) {
    return unconfigured("invalid", "POSADA_WHATSAPP_GRAPH_VERSION debe tener la forma v21.0");
  }

  if (mode === "local") {
    if (!LOOPBACK.has(url.hostname) || url.protocol !== "http:") {
      return unconfigured("invalid", "el modo local solo admite una API de prueba en 127.0.0.1");
    }
    if (envMode !== "local") {
      return unconfigured("invalid", "el modo local de WhatsApp requiere POSADA_ENV_MODE=local");
    }
  } else {
    if (url.protocol !== "https:" || LOOPBACK.has(url.hostname)) {
      return unconfigured("invalid", "sandbox y live requieren la API de Meta por HTTPS");
    }
    if (mode === "sandbox" && envMode === "live") {
      return unconfigured("invalid", "una instalación en vivo no usa el modo sandbox de WhatsApp");
    }
    if (mode === "live" && envMode !== "live") {
      return unconfigured("invalid", "el modo live de WhatsApp requiere POSADA_ENV_MODE=live");
    }
  }

  return {
    state: "configured",
    mode,
    accountRef,
    accessToken,
    appSecret,
    verifyToken,
    graphBaseUrl,
    graphVersion,
  };
}

/** What the send boundary passes to the database when WhatsApp can be queued. */
export interface WhatsAppDispatch {
  accountRef: string;
  mode: WhatsAppMode;
}

export function whatsappDispatch(config: WhatsAppConfig): WhatsAppDispatch | null {
  return config.state === "configured"
    ? { accountRef: config.accountRef, mode: config.mode }
    : null;
}
