// Nestiz runtime configuration. TEST MODE ONLY: Booking.com/Expedia are simulated by Nestiz
// and nothing reaches a real OTA. Live mode is deliberately not implemented: switching would
// need an owner decision, Nestiz activation and an extranet validation that disconnects the
// current channel manager (docs/INTEGRATIONS.md). Secrets come from the worker environment
// only and are never logged or stored in the database.
import { outboundProvidersDisabled } from "@/platform/demo-mode";

export const NESTIZ_PROVIDER = "nestiz";
export const NESTIZ_DEFAULT_BASE_URL = "https://nestiz.fr/api/v1";
export const NESTIZ_TEST_KEY_PREFIX = "nz_test_";
export const NESTIZ_MODE_LABEL = "Nestiz · modo prueba (simulado)";

const ALLOWED_HOSTS = new Set(["nestiz.fr", "app.nestizapp.fr"]);
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export type NestizUnconfiguredReason =
  "not_set" | "demo_mode" | "live_refused" | "key_not_test" | "invalid";

export type NestizConfig =
  | {
      state: "configured";
      mode: "test";
      /** https://nestiz.fr/api/v1, or a loopback fake server in tests. */
      baseUrl: string;
      apiKey: string;
      /** PosadaOS channel account (public.channel_accounts.account_ref) served by this key. */
      accountRef: string;
      /** whsec_… secret of the Nestiz webhook; null = webhooks not accepted (pull only). */
      webhookSecret: string | null;
    }
  | { state: "unconfigured"; reason: NestizUnconfiguredReason; message: string };

/** True for a key Nestiz issues in test mode; every other key is refused. */
export function isTestKey(key: string | undefined | null): boolean {
  return typeof key === "string" && /^nz_test_[A-Za-z0-9_-]{8,200}$/.test(key.trim());
}

export function readNestizConfig(
  env: Record<string, string | undefined> = process.env,
): NestizConfig {
  const off = (reason: NestizUnconfiguredReason, message: string): NestizConfig => ({
    state: "unconfigured",
    reason,
    message,
  });
  if (outboundProvidersDisabled(env)) {
    return off("demo_mode", "Modo demostración: Nestiz está desactivado y no se envía nada.");
  }
  const mode = env.POSADA_NESTIZ_MODE?.trim();
  if (!mode) return off("not_set", "Nestiz no está configurado en esta instalación.");
  if (mode === "live") {
    return off(
      "live_refused",
      "Nestiz: el modo real no está habilitado. Requiere decisión del propietario, activación de Nestiz y validar el proveedor en las extranets (lo que desconecta el gestor actual).",
    );
  }
  if (mode !== "test") {
    return off("invalid", "Nestiz: POSADA_NESTIZ_MODE debe ser «test».");
  }
  const apiKey = env.POSADA_NESTIZ_API_KEY?.trim() ?? "";
  if (!isTestKey(apiKey)) {
    return off(
      "key_not_test",
      "Nestiz: solo se acepta una clave de prueba (nz_test_…). No se envía nada con otras claves.",
    );
  }
  const accountRef = env.POSADA_NESTIZ_ACCOUNT_REF?.trim() ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(accountRef)) {
    return off("invalid", "Nestiz: POSADA_NESTIZ_ACCOUNT_REF falta o no es válido.");
  }
  let url: URL;
  try {
    url = new URL(env.POSADA_NESTIZ_BASE_URL?.trim() || NESTIZ_DEFAULT_BASE_URL);
  } catch {
    return off("invalid", "Nestiz: POSADA_NESTIZ_BASE_URL no es una URL válida.");
  }
  const official = url.protocol === "https:" && ALLOWED_HOSTS.has(url.hostname);
  const loopbackFake = url.protocol === "http:" && LOOPBACK.has(url.hostname);
  if (!official && !loopbackFake) {
    return off("invalid", "Nestiz: solo se permite nestiz.fr o un simulador en este equipo.");
  }
  const secret = env.POSADA_NESTIZ_WEBHOOK_SECRET?.trim() || null;
  return {
    state: "configured",
    mode: "test",
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, "")}`,
    apiKey,
    accountRef,
    webhookSecret: secret && secret.length >= 16 ? secret : null,
  };
}
