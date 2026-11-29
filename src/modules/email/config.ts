// E-mail channel configuration (P11). Provider-neutral: any SMTP submission service can send,
// and any provider that can POST a signed, normalized JSON event can deliver replies.
// The channel stays unconfigured until its server settings are supplied.
//
// Modes are visibly distinct:
//   local   — SMTP on a loopback host (the local mail catcher); nothing leaves the machine.
//   sandbox — a provider's test environment; not allowed when POSADA_ENV_MODE=live.
//   live    — real delivery; only with POSADA_ENV_MODE=live and TLS required.
// Demo installations (POSADA_DEMO_MODE=1) are always unconfigured for e-mail.
import { z } from "zod";
import { outboundProvidersDisabled } from "@/platform/demo-mode";

export const EMAIL_PROVIDER = "email";
export const EMAIL_SEND_KIND = "message.send";
export const EMAIL_RECEIVED_KIND = "email.received";
export const GMAIL_SMTP_HOST = "smtp.gmail.com";
export const GMAIL_FROM_MISMATCH =
  "El remitente debe coincidir con la cuenta de Gmail configurada o con un alias verificado en Gmail y autorizado en el servidor.";
export const EMAIL_DAILY_CAP_TEXT =
  "Este hotel alcanzó el límite de 100 correos en 24 horas. Los envíos pendientes reservan un cupo. Revise la cola o espere a que se libere un cupo.";

export const EMAIL_MODES = ["local", "sandbox", "live"] as const;
export type EmailMode = (typeof EMAIL_MODES)[number];

export const EMAIL_MODE_LABELS: Record<EmailMode, string> = {
  local: "local (buzón de pruebas; no sale del equipo)",
  sandbox: "sandbox (entorno de pruebas del proveedor)",
  live: "en vivo",
};

export interface SmtpSettings {
  host: string;
  port: number;
  /** Implicit TLS (usually port 465). Otherwise STARTTLS, required outside local mode. */
  secure: boolean;
  requireTls: boolean;
  auth: { user: string; pass: string } | null;
  gmailSenders?: readonly string[];
}

export type EmailUnconfiguredReason = "not_set" | "invalid" | "demo_mode";

export type EmailChannelConfig =
  | {
      state: "configured";
      mode: EmailMode;
      accountRef: string;
      /** Outbound transport. Inbound-only configuration is not supported. */
      smtp: SmtpSettings;
      /** Null when no inbound secret is set: the inbound route then refuses every request. */
      inboundSecret: string | null;
    }
  | { state: "unconfigured"; reason: EmailUnconfiguredReason; message: string };

const ACCOUNT_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
export const MIN_INBOUND_SECRET_LENGTH = 32;

function unconfigured(
  reason: EmailUnconfiguredReason,
  detail?: string,
): Extract<EmailChannelConfig, { state: "unconfigured" }> {
  const message =
    reason === "demo_mode"
      ? "Modo demostración: el correo electrónico está desactivado y no se envía ni recibe nada."
      : reason === "not_set"
        ? "El correo electrónico no está configurado en esta instalación. Los mensajes no se envían; los borradores se conservan."
        : `La configuración del correo electrónico no es válida (${detail}). No se envía ni recibe nada hasta corregirla.`;
  return { state: "unconfigured", reason, message };
}

/** Reads and validates the e-mail settings. Never returns credentials in messages. */
export function readEmailConfig(
  env: Record<string, string | undefined> = process.env,
): EmailChannelConfig {
  if (outboundProvidersDisabled(env)) return unconfigured("demo_mode");
  const rawMode = env.POSADA_EMAIL_MODE?.trim();
  if (!rawMode) return unconfigured("not_set");
  if (!(EMAIL_MODES as readonly string[]).includes(rawMode)) {
    return unconfigured("invalid", "POSADA_EMAIL_MODE debe ser local, sandbox o live");
  }
  const mode = rawMode as EmailMode;
  const envMode = env.POSADA_ENV_MODE?.trim() || "local";
  const accountRef = env.POSADA_EMAIL_ACCOUNT_REF?.trim() ?? "";
  if (!ACCOUNT_REF.test(accountRef)) {
    return unconfigured("invalid", "POSADA_EMAIL_ACCOUNT_REF falta o no es válido");
  }

  const host = env.POSADA_EMAIL_SMTP_HOST?.trim().toLowerCase() ?? "";
  const port = Number(env.POSADA_EMAIL_SMTP_PORT);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return unconfigured("invalid", "faltan POSADA_EMAIL_SMTP_HOST o POSADA_EMAIL_SMTP_PORT");
  }
  const secureRaw = env.POSADA_EMAIL_SMTP_SECURE?.trim();
  if (secureRaw && secureRaw !== "true" && secureRaw !== "false") {
    return unconfigured("invalid", "POSADA_EMAIL_SMTP_SECURE debe ser true o false");
  }
  const secure = secureRaw === "true";
  const user = env.POSADA_EMAIL_SMTP_USER?.trim() ?? "";
  let pass = env.POSADA_EMAIL_SMTP_PASSWORD ?? "";
  if (Boolean(user) !== Boolean(pass)) {
    return unconfigured("invalid", "defina usuario y contraseña SMTP juntos");
  }

  if (mode === "local") {
    if (!LOOPBACK.has(host)) {
      return unconfigured("invalid", "el modo local solo admite un servidor SMTP en 127.0.0.1");
    }
    if (envMode !== "local") {
      return unconfigured("invalid", "el modo local de correo requiere POSADA_ENV_MODE=local");
    }
  }
  if (mode === "sandbox" && envMode === "live") {
    return unconfigured("invalid", "una instalación en vivo no usa el modo sandbox de correo");
  }
  if (mode === "live" && envMode !== "live") {
    return unconfigured("invalid", "el modo live de correo requiere POSADA_ENV_MODE=live");
  }

  const aliases = env.POSADA_EMAIL_GMAIL_VERIFIED_ALIASES?.trim();
  const gmail =
    host === GMAIL_SMTP_HOST ||
    Boolean(aliases) ||
    (mode === "live" && /@(gmail|googlemail)\.com$/i.test(user));
  let gmailSenders: string[] | undefined;
  if (gmail) {
    if (host !== GMAIL_SMTP_HOST || mode !== "live") {
      return unconfigured("invalid", "Gmail requiere smtp.gmail.com y el modo live");
    }
    if (!((port === 465 && secure) || (port === 587 && !secure))) {
      return unconfigured(
        "invalid",
        "Gmail requiere puerto 465 con TLS implícito o 587 con STARTTLS",
      );
    }
    pass = pass.replace(/ /g, "");
    if (!z.email().safeParse(user).success || !/^[a-z0-9]{16}$/i.test(pass)) {
      return unconfigured(
        "invalid",
        "Gmail requiere la dirección completa y una contraseña de aplicación de 16 caracteres",
      );
    }
    gmailSenders = [user, ...(aliases?.split(",").map((alias) => alias.trim()) ?? [])].map(
      (address) => address.toLowerCase(),
    );
    if (!gmailSenders.every((address) => z.email().safeParse(address).success)) {
      return unconfigured("invalid", "revise los alias de remitente autorizados para Gmail");
    }
  }

  const secret = env.POSADA_EMAIL_INBOUND_SECRET ?? "";
  if (secret && secret.length < MIN_INBOUND_SECRET_LENGTH) {
    return unconfigured(
      "invalid",
      `POSADA_EMAIL_INBOUND_SECRET debe tener al menos ${MIN_INBOUND_SECRET_LENGTH} caracteres`,
    );
  }

  return {
    state: "configured",
    mode,
    accountRef,
    smtp: {
      host,
      port,
      secure,
      requireTls: mode !== "local" && !secure,
      auth: user ? { user, pass } : null,
      ...(gmailSenders ? { gmailSenders } : {}),
    },
    inboundSecret: secret || null,
  };
}

/** What the send boundary passes to the database when e-mail can be queued. */
export interface EmailDispatch {
  accountRef: string;
  mode: EmailMode;
}

export function emailDispatch(config: EmailChannelConfig): EmailDispatch | null {
  return config.state === "configured"
    ? { accountRef: config.accountRef, mode: config.mode }
    : null;
}

export function emailSenderAllowed(smtp: SmtpSettings, address: string): boolean {
  return !smtp.gmailSenders || smtp.gmailSenders.includes(address.trim().toLowerCase());
}
