// Runtime configuration of an OTA provider. No official credentials exist, so the only mode
// that can produce an adapter is "fake": the provider's local fake server on a loopback host,
// for tests and local demonstrations. "test" and "live" are recognised but always resolve to
// unconfigured, because the payload shapes are not certified and no access was granted
// (docs/INTEGRATIONS.md §2-3). Nothing here ever addresses a real provider host.
import { outboundProvidersDisabled } from "@/platform/demo-mode";
import { OTA_PROVIDER_LABELS, type OtaProvider } from "./types";

export type OtaUnconfiguredReason =
  "not_set" | "demo_mode" | "invalid" | "access_pending" | "env_not_allowed";

export type OtaRuntime =
  | {
      state: "configured";
      provider: OtaProvider;
      mode: "fake";
      /** Loopback base URL of the provider's fake server. */
      endpoint: string;
      /** Fictional bearer token understood by the fake server only. */
      token: string;
    }
  | {
      state: "unconfigured";
      provider: OtaProvider;
      reason: OtaUnconfiguredReason;
      message: string;
    };

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export const PROVIDER_ACCESS_NOTES: Record<OtaProvider, string> = {
  booking:
    "Booking.com pausó la incorporación de nuevos proveedores de conectividad y no acepta conexiones directas de propiedades individuales. No hay credenciales ni acceso aprobado: la conexión directa queda pendiente de acceso (needs-access).",
  expedia:
    "Expedia no acepta conexiones API directas de propiedades individuales; requiere aceptación como proveedor de software/conectividad. No hay credenciales ni acceso aprobado: la conexión directa queda pendiente de acceso (needs-access).",
};

function envPrefix(provider: OtaProvider) {
  return provider === "booking" ? "POSADA_BOOKING" : "POSADA_EXPEDIA";
}

export function readOtaRuntime(
  provider: OtaProvider,
  env: Record<string, string | undefined> = process.env,
): OtaRuntime {
  const label = OTA_PROVIDER_LABELS[provider];
  const unconfigured = (reason: OtaUnconfiguredReason, message: string): OtaRuntime => ({
    state: "unconfigured",
    provider,
    reason,
    message,
  });
  if (outboundProvidersDisabled(env)) {
    return unconfigured(
      "demo_mode",
      `Modo demostración: ${label} está desactivado y no se envía ni recibe nada.`,
    );
  }
  const prefix = envPrefix(provider);
  const mode = env[`${prefix}_MODE`]?.trim();
  if (!mode) {
    return unconfigured(
      "not_set",
      `${label}: sin credenciales ni acceso aprobado. Pendiente de acceso (needs-access); no se envía ni recibe nada.`,
    );
  }
  if (mode === "test" || mode === "live") {
    return unconfigured(
      "access_pending",
      `${label}: el modo «${mode}» requiere acceso oficial aprobado y formatos certificados, que no existen. Pendiente de acceso (needs-access).`,
    );
  }
  if (mode !== "fake") {
    return unconfigured("invalid", `${label}: ${prefix}_MODE no es válido; no se envía nada.`);
  }
  const envMode = env.POSADA_ENV_MODE?.trim() || "local";
  if (envMode !== "local" && envMode !== "test") {
    return unconfigured(
      "env_not_allowed",
      `${label}: el simulador local solo se permite en instalaciones locales o de prueba.`,
    );
  }
  const endpoint = env[`${prefix}_ENDPOINT`]?.trim() ?? "";
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return unconfigured("invalid", `${label}: ${prefix}_ENDPOINT falta o no es una URL válida.`);
  }
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) {
    return unconfigured(
      "invalid",
      `${label}: el simulador debe escuchar en este equipo (127.0.0.1); no se contacta ningún otro host.`,
    );
  }
  const token = env[`${prefix}_FAKE_TOKEN`]?.trim() || "token-ficticio";
  return { state: "configured", provider, mode: "fake", endpoint: url.origin, token };
}

export const RUNTIME_MODE_LABEL = "Simulador local (no es una conexión real ni certificada)";
