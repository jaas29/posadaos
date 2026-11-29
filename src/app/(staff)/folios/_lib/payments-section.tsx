// P08 "Cobros en línea" section of one folio: create a hosted payment link, attempt history
// with states and verified evidence, and refund requests. Server component.
import type { Actor } from "@/contracts/access";
import { authorize } from "@/modules/access";
import { formatFinanceMoney, type FolioDetail } from "@/modules/finance";
import {
  ATTEMPT_STATE_LABELS,
  CREATE_LINK_PERMISSION,
  PAYMENT_MODE_LABELS,
  REFUND_PERMISSION,
  REFUND_STATE_LABELS,
  REFUNDABLE_STATES,
  VERIFIABLE_STATES,
  type PaymentAttemptView,
  type PaymentConfig,
} from "@/modules/payments";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import styles from "../_ui/finance.module.css";
import {
  CreatePaymentLinkForm,
  RequestRefundForm,
  VerifyAttemptForm,
  VerifyRefundForm,
} from "./payment-forms";

const EVENT_LABELS: Record<string, string> = {
  "checkout.created": "Enlace creado por el procesador",
  "checkout.failed": "El procesador no creó el enlace",
  "checkout.unknown": "Sin respuesta del procesador (tiempo agotado)",
  "payment.succeeded": "Pago confirmado",
  "payment.failed": "Pago rechazado",
  "checkout.expired": "Enlace vencido",
  "refund.succeeded": "Reembolso confirmado",
  "refund.failed": "Reembolso fallido",
};
const EVIDENCE_LABELS: Record<string, string> = {
  webhook: "notificación firmada",
  verification: "verificación del servidor",
  adapter_response: "respuesta del procesador",
};
const OUTCOME_LABELS: Record<string, string> = {
  applied: "aplicado",
  duplicate_payment: "duplicado, no se aplicó dos veces",
  stale_ignored: "sin efecto (llegó tarde o fuera de orden)",
  currency_mismatch: "rechazado: moneda distinta",
  amount_mismatch: "en revisión: monto distinto",
};

const TONE: Record<string, string> = {
  paid: "border-positive bg-positive-surface text-positive",
  partially_paid: "border-sky-300 bg-sky-50 text-sky-900",
  overpaid: "border-amber-300 bg-amber-50 text-amber-900",
  needs_review: "border-red-300 bg-red-50 text-red-900",
  unknown: "border-red-300 bg-red-50 text-red-900",
  creation_failed: "border-red-300 bg-red-50 text-red-900",
  declined: "border-amber-300 bg-amber-50 text-amber-900",
};

export function attemptDisplayState(a: PaymentAttemptView, now: Date) {
  if (a.state === "open" && a.expiresAt && new Date(a.expiresAt) <= now) return "abandoned";
  return a.state;
}

export function PaymentsSection({
  actor,
  folio,
  reservationId,
  attempts,
  config,
  when,
}: {
  actor: Actor;
  folio: FolioDetail;
  reservationId: string;
  attempts: PaymentAttemptView[] | null;
  config: PaymentConfig;
  when: Intl.DateTimeFormat;
}) {
  const fmt = (minor: string) => formatFinanceMoney(minor, folio.currency, folio.scale);
  const canLink = authorize(actor, CREATE_LINK_PERMISSION);
  const canRefund = authorize(actor, REFUND_PERMISSION);
  const modeLabel =
    config.state === "configured"
      ? PAYMENT_MODE_LABELS[config.mode]
      : PAYMENT_MODE_LABELS.unconfigured;
  const now = new Date();
  const mine = (attempts ?? []).filter((a) => a.folioId === folio.folioId);
  const hasPaid = mine.some((a) => REFUNDABLE_STATES.has(a.state));

  return (
    <section
      className={`${styles.section} space-y-4`}
      aria-labelledby={`pay-${folio.folioId}`}
      data-testid="online-payments"
      data-currency={folio.currency}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`pay-${folio.folioId}`} className="text-base font-semibold">
          Cobros en línea · folio {folio.currency}
        </h2>
        <Badge
          className={
            config.state === "configured"
              ? "border-amber-300 bg-amber-50 text-amber-900"
              : "border-stone-300 bg-stone-100 text-stone-700"
          }
        >
          <span
            data-testid="payment-mode"
            data-mode={config.state === "configured" ? config.mode : "unconfigured"}
          >
            {modeLabel}
          </span>
        </Badge>
      </div>
      {config.state !== "configured" ? (
        <div data-testid="payments-unconfigured">
          <Alert tone="info" title="Cobro en línea pendiente">
            {config.message} Puede registrar pagos en efectivo o transferencia como movimientos
            manuales.
          </Alert>
        </div>
      ) : null}
      {attempts === null ? (
        <Alert tone="error" title="Historial de cobros no disponible">
          No se pudo leer el historial de cobros en línea. No se asume ningún pago.
        </Alert>
      ) : mine.length === 0 ? (
        <p className="text-sm text-stone-600">Sin cobros en línea en este folio.</p>
      ) : (
        <ul className="space-y-3" data-testid="attempt-history">
          {mine.map((a) => {
            const display = attemptDisplayState(a, now);
            return (
              <li
                key={a.id}
                className="space-y-3 border-t border-stone-200 py-4 wrap-anywhere"
                data-testid="payment-attempt"
                data-state={display}
                data-attempt-id={a.id}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <p className="font-medium">
                    {a.description} · {fmt(a.amountMinor)}
                    {a.mode === "test" ? (
                      <Badge className="ml-2 border-amber-300 bg-amber-50 text-amber-900">
                        Prueba
                      </Badge>
                    ) : null}
                  </p>
                  <Badge
                    className={TONE[display] ?? "border-stone-300 bg-stone-100 text-stone-700"}
                  >
                    <span data-testid="attempt-state">{ATTEMPT_STATE_LABELS[display]}</span>
                  </Badge>
                </div>
                <p className="text-xs text-stone-600">
                  Creado el {when.format(new Date(a.createdAt))}
                  {a.paidMinor !== "0" ? ` · Confirmado: ${fmt(a.paidMinor)}` : ""}
                  {a.expiresAt ? ` · Vence ${when.format(new Date(a.expiresAt))}` : ""}
                  {a.checkoutReference ? ` · Ref. ${a.checkoutReference}` : ""}
                </p>
                {a.checkoutUrl &&
                (a.state === "open" || a.state === "declined") &&
                display !== "abandoned" ? (
                  <p className="text-sm">
                    Enlace para el huésped:{" "}
                    <a
                      href={a.checkoutUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-brand-700 underline"
                      data-testid="checkout-link"
                    >
                      {a.mode === "test" ? "Abrir página de pago simulada" : "Abrir página de pago"}
                    </a>
                  </p>
                ) : null}
                {a.events.length > 0 ? (
                  <ol className="space-y-0.5 text-xs text-stone-600" data-testid="attempt-events">
                    {a.events.map((e) => (
                      <li key={e.id}>
                        {when.format(new Date(e.receivedAt))} ·{" "}
                        {EVENT_LABELS[e.eventType] ?? e.eventType}
                        {e.amountMinor && e.currency
                          ? ` · ${formatFinanceMoney(e.amountMinor, e.currency, folio.scale)}`
                          : ""}{" "}
                        ({EVIDENCE_LABELS[e.evidence]}; {OUTCOME_LABELS[e.outcome] ?? e.outcome})
                      </li>
                    ))}
                  </ol>
                ) : null}
                {a.refunds.length > 0 ? (
                  <ul className="space-y-1 text-sm" data-testid="refund-history">
                    {a.refunds.map((r) => (
                      <li
                        key={r.id}
                        className="flex flex-wrap items-center gap-2"
                        data-testid="payment-refund"
                        data-state={r.state}
                      >
                        <span>
                          Reembolso {fmt(r.amountMinor)} · {REFUND_STATE_LABELS[r.state]} · Motivo:{" "}
                          {r.reason}
                        </span>
                        {canRefund &&
                        ["requested", "submitted", "unknown", "unconfigured"].includes(r.state) &&
                        config.state === "configured" ? (
                          <VerifyRefundForm reservationId={reservationId} refundId={r.id} />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="flex flex-wrap items-start gap-3">
                  {canLink &&
                  config.state === "configured" &&
                  VERIFIABLE_STATES.has(a.state) &&
                  a.mode !== "unconfigured" ? (
                    <VerifyAttemptForm reservationId={reservationId} attemptId={a.id} />
                  ) : null}
                  {REFUNDABLE_STATES.has(a.state) && canRefund ? (
                    <RequestRefundForm
                      reservationId={reservationId}
                      attemptId={a.id}
                      currency={a.currency}
                      scale={folio.scale}
                      idempotencyKey={crypto.randomUUID()}
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {hasPaid && !canRefund ? (
        <p className="text-sm text-stone-700" data-testid="refund-unavailable">
          Solicitar reembolso: solo un propietario/a (o personal con permiso de reembolso) puede
          hacerlo. Su rol no tiene ese permiso.
        </p>
      ) : null}
      {canLink ? (
        <div className="border-t border-stone-100 pt-3">
          <h3 className="mb-2 text-sm font-semibold">Crear enlace de pago</h3>
          <CreatePaymentLinkForm
            reservationId={reservationId}
            folioId={folio.folioId}
            currency={folio.currency}
            scale={folio.scale}
            idempotencyKey={crypto.randomUUID()}
            modeLabel={modeLabel}
          />
        </div>
      ) : (
        <p className="text-sm text-stone-600">Su rol no puede crear enlaces de pago.</p>
      )}
    </section>
  );
}
