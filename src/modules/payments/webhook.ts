// Payment webhook processing (P08), independent of the HTTP framework. Order: configuration
// -> adapter authentication (signature + replay window) -> normalized evidence -> one
// idempotent database application. Nothing is stored before verification succeeds, and the
// raw body is never stored or logged.
import type { SqlQueryable } from "@/modules/channels";
import type { PaymentConfig } from "./config";
import { createSimulatedProvider, type FetchLike, type SimulatedFaults } from "./simulated";
import { applyEvidence } from "./trusted";
import type { PaymentProviderAdapter } from "./types";

/** The configured adapter, or null when payments are unconfigured or the store is absent. */
export function resolvePaymentProvider(
  config: PaymentConfig,
  sql: SqlQueryable | null,
  options: { fetch?: FetchLike; faults?: SimulatedFaults } = {},
): PaymentProviderAdapter | null {
  if (config.state !== "configured" || !sql) return null;
  return createSimulatedProvider({ sql, config, fetch: options.fetch, faults: options.faults });
}

const REFUSALS: Record<string, string> = {
  payments_unconfigured: "No hay un procesador de pagos configurado.",
  payload_too_large: "El contenido excede el tamaño permitido.",
  signature_missing: "Falta la firma de la notificación.",
  signature_invalid: "La firma de la notificación no es válida.",
  timestamp_invalid: "La marca de tiempo no es válida.",
  timestamp_expired: "La notificación está fuera de la ventana permitida.",
  payload_invalid: "El contenido de la notificación no es válido.",
  payment_reference_unknown: "La referencia de pago no corresponde a ningún cobro.",
  store_unavailable: "No se pudo registrar la notificación; reintente.",
};

export interface PaymentWebhookResponse {
  status: number;
  body: {
    status: "accepted" | "refused";
    code: string;
    message: string;
    replayed?: boolean;
  };
}

function refuse(status: number, code: string): PaymentWebhookResponse {
  return {
    status,
    body: { status: "refused", code, message: REFUSALS[code] ?? "Solicitud rechazada." },
  };
}

export async function receivePaymentWebhook(input: {
  adapter: PaymentProviderAdapter | null;
  sql: SqlQueryable | null;
  rawBody: string;
  headers: { get(name: string): string | null };
  now: Date;
}): Promise<PaymentWebhookResponse> {
  if (!input.adapter || !input.sql) return refuse(503, "payments_unconfigured");
  const verified = input.adapter.verifyWebhook({
    rawBody: input.rawBody,
    headers: input.headers,
    now: input.now,
  });
  if (!verified.ok) return refuse(verified.status, verified.code);
  const applied = await applyEvidence(input.sql, input.adapter.provider, verified.evidence);
  if (applied.status === "unknown_reference") return refuse(404, "payment_reference_unknown");
  if (applied.status === "invalid") return refuse(422, "payload_invalid");
  if (applied.status === "store_unavailable") return refuse(503, "store_unavailable");
  const r = applied.data;
  return {
    status: 200,
    body: {
      status: "accepted",
      code: r.replayed ? "duplicate_ignored" : r.outcome,
      message: r.replayed
        ? "Esta notificación ya se había procesado; no se aplicó dos veces."
        : r.outcome === "applied"
          ? "Notificación verificada y aplicada."
          : r.outcome === "currency_mismatch"
            ? "Moneda distinta a la del cobro: no se registró; queda para revisión."
            : "Notificación verificada; no cambió el registro.",
      replayed: r.replayed,
    },
  };
}
