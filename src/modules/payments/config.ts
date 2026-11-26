// Payment processor configuration (P08). The hotel's real processor is UNKNOWN (G-PAY), so
// the only implemented provider is the SIMULATED TEST PROVIDER, and everything else is an
// explicit "unconfigured" state. Modes are visibly distinct:
//   test         — simulated provider; local hosted page; no money moves. Refused when live.
//   unconfigured — no processor: links are recorded as pending, nothing is charged.
// Demo installations (POSADA_DEMO_MODE=1) are always unconfigured for payments.
import { outboundProvidersDisabled } from "@/platform/demo-mode";

export const SIMULATED_PROVIDER = "simulado";
export const UNCONFIGURED_PROVIDER = "ninguno";
export const UNCONFIGURED_ACCOUNT = "sin-configurar";
export const REFUND_KIND = "payment.refund";
export const MIN_WEBHOOK_SECRET_LENGTH = 32;

export type PaymentMode = "test" | "sandbox" | "live";

export const PAYMENT_MODE_LABELS: Record<PaymentMode | "unconfigured", string> = {
  test: "MODO DE PRUEBA (procesador simulado; no se cobra dinero real)",
  sandbox: "sandbox del procesador",
  live: "en vivo",
  unconfigured: "sin procesador configurado",
};

export type PaymentUnconfiguredReason = "not_set" | "invalid" | "demo_mode";

export type PaymentConfig =
  | {
      state: "configured";
      provider: typeof SIMULATED_PROVIDER;
      mode: "test";
      accountRef: string;
      webhookSecret: string;
      /** Where the simulated provider delivers its signed webhooks (this app, loopback). */
      webhookUrl: string;
      /** Minutes until a simulated checkout expires. */
      checkoutTtlMinutes: number;
    }
  | { state: "unconfigured"; reason: PaymentUnconfiguredReason; message: string };

const ACCOUNT_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function unconfigured(
  reason: PaymentUnconfiguredReason,
  detail?: string,
): Extract<PaymentConfig, { state: "unconfigured" }> {
  const message =
    reason === "demo_mode"
      ? "Modo demostración: los cobros y reembolsos en línea están desactivados. No se cobra ni se devuelve dinero."
      : reason === "not_set"
        ? "No hay un procesador de pagos configurado en esta instalación. El enlace queda pendiente y no se cobró nada."
        : `La configuración del procesador de pagos no es válida (${detail}). No se cobra ni se devuelve nada hasta corregirla.`;
  return { state: "unconfigured", reason, message };
}

/** Reads and validates payment settings. Never includes secrets in messages. */
export function readPaymentConfig(
  env: Record<string, string | undefined> = process.env,
): PaymentConfig {
  if (outboundProvidersDisabled(env)) return unconfigured("demo_mode");
  const provider = env.POSADA_PAYMENT_PROVIDER?.trim();
  if (!provider) return unconfigured("not_set");
  if (provider !== SIMULATED_PROVIDER) {
    return unconfigured(
      "invalid",
      `procesador "${provider.slice(0, 40)}" sin adaptador; el procesador real aún no se conoce (G-PAY)`,
    );
  }
  const envMode = env.POSADA_ENV_MODE?.trim() || "local";
  if (envMode === "live") {
    return unconfigured("invalid", "el procesador simulado no se permite con POSADA_ENV_MODE=live");
  }
  const accountRef = env.POSADA_PAYMENT_ACCOUNT_REF?.trim() ?? "";
  if (!ACCOUNT_REF.test(accountRef)) {
    return unconfigured("invalid", "POSADA_PAYMENT_ACCOUNT_REF falta o no es válido");
  }
  const secret = env.POSADA_PAYMENT_WEBHOOK_SECRET ?? "";
  if (secret.length < MIN_WEBHOOK_SECRET_LENGTH) {
    return unconfigured(
      "invalid",
      `POSADA_PAYMENT_WEBHOOK_SECRET debe tener al menos ${MIN_WEBHOOK_SECRET_LENGTH} caracteres`,
    );
  }
  const port = Number(env.POSADA_APP_PORT ?? 3100 + Number(env.POSADA_SLOT ?? 0));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return unconfigured("invalid", "POSADA_APP_PORT no es válido");
  }
  const ttl = Number(env.POSADA_PAYMENT_CHECKOUT_TTL_MINUTES ?? 60);
  return {
    state: "configured",
    provider: SIMULATED_PROVIDER,
    mode: "test",
    accountRef,
    webhookSecret: secret,
    webhookUrl: `http://127.0.0.1:${port}/api/canales/pagos/webhook`,
    checkoutTtlMinutes: Number.isInteger(ttl) && ttl >= 1 && ttl <= 7 * 24 * 60 ? ttl : 60,
  };
}
