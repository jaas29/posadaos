"use client";

import { Button } from "@/ui/button";
import styles from "../_ui/finance.module.css";
import { Field, Input, Textarea } from "@/ui/field";
import { useWorkspaceForm } from "../../reservas/_lib/use-workspace-form";
import { FinanceAlert } from "./forms";
import type { FinanceFormState } from "./form-state";
import {
  createPaymentLinkAction,
  requestRefundAction,
  verifyAttemptAction,
  verifyRefundAction,
} from "./payment-actions";

type Action = (prev: FinanceFormState, formData: FormData) => Promise<FinanceFormState>;

function usePaymentForm(action: Action) {
  return useWorkspaceForm(action as never, { status: "idle" }) as unknown as {
    state: FinanceFormState;
    formAction: (formData: FormData) => void;
    pending: boolean;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
}

const errorFor = (state: FinanceFormState, name: string) =>
  state.field === name ? state.message : undefined;

export function CreatePaymentLinkForm({
  reservationId,
  folioId,
  currency,
  scale,
  idempotencyKey,
  modeLabel,
}: {
  reservationId: string;
  folioId: string;
  currency: string;
  scale: number;
  idempotencyKey: string;
  modeLabel: string;
}) {
  const { state, formAction, pending, onSubmit } = usePaymentForm(createPaymentLinkAction);
  const id = (n: string) => `${folioId}-pay-${n}`;
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="space-y-3"
      aria-label={`Crear enlace de pago en ${currency}`}
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="reservationId" value={reservationId} />
      <input type="hidden" name="folioId" value={folioId} />
      <input type="hidden" name="currency" value={currency} />
      <FinanceAlert
        state={state}
        fieldId={
          state.field ? id(state.field === "amountMinor" ? "amount" : state.field) : undefined
        }
      />
      <div className={styles.formGrid}>
        <Field
          label={`Monto a cobrar (${currency})`}
          htmlFor={id("amount")}
          hint={scale === 0 ? "Sin decimales." : `Hasta ${scale} decimales (ej. 125,50).`}
          error={errorFor(state, "amount")}
        >
          <Input
            id={id("amount")}
            name="amount"
            inputMode="decimal"
            required
            autoComplete="off"
            defaultValue={state.values?.amount}
          />
        </Field>
        <Field
          label="Concepto del cobro"
          htmlFor={id("description")}
          error={errorFor(state, "description")}
        >
          <Input
            id={id("description")}
            name="description"
            required
            maxLength={300}
            defaultValue={state.values?.description ?? "Depósito de la reserva"}
          />
        </Field>
      </div>
      <p className="text-xs text-stone-600">
        Procesador: {modeLabel}. El huésped ingresa la tarjeta solo en la página del procesador;
        PosadaOS nunca recibe número de tarjeta ni CVC. El pago cuenta solo cuando el procesador lo
        confirma con evidencia verificada.
      </p>
      <Button type="submit" disabled={pending}>
        {pending ? "Creando…" : "Crear enlace de pago"}
      </Button>
    </form>
  );
}

export function VerifyAttemptForm({
  reservationId,
  attemptId,
}: {
  reservationId: string;
  attemptId: string;
}) {
  const { state, formAction, pending, onSubmit } = usePaymentForm(verifyAttemptAction);
  return (
    <form action={formAction} onSubmit={onSubmit} aria-label="Verificar con el procesador">
      <input type="hidden" name="reservationId" value={reservationId} />
      <input type="hidden" name="attemptId" value={attemptId} />
      <FinanceAlert state={state} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Verificando…" : "Verificar con el procesador"}
      </Button>
    </form>
  );
}

export function RequestRefundForm({
  reservationId,
  attemptId,
  currency,
  scale,
  idempotencyKey,
}: {
  reservationId: string;
  attemptId: string;
  currency: string;
  scale: number;
  idempotencyKey: string;
}) {
  const { state, formAction, pending, onSubmit } = usePaymentForm(requestRefundAction);
  const id = (n: string) => `${attemptId}-refund-${n}`;
  return (
    <details className="text-sm" open={state.status === "error"}>
      <summary className="cursor-pointer font-medium text-brand-700 underline">
        Solicitar reembolso
      </summary>
      <form
        action={formAction}
        onSubmit={onSubmit}
        className="mt-2 max-w-xl space-y-2"
        aria-label="Solicitar reembolso"
      >
        <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
        <input type="hidden" name="reservationId" value={reservationId} />
        <input type="hidden" name="attemptId" value={attemptId} />
        <input type="hidden" name="currency" value={currency} />
        <FinanceAlert
          state={state}
          fieldId={
            state.field ? id(state.field === "amountMinor" ? "amount" : state.field) : undefined
          }
        />
        <Field
          label={`Monto a reembolsar (${currency})`}
          htmlFor={id("amount")}
          hint={scale === 0 ? "Sin decimales." : `Hasta ${scale} decimales.`}
          error={errorFor(state, "amount")}
        >
          <Input
            id={id("amount")}
            name="amount"
            inputMode="decimal"
            required
            autoComplete="off"
            defaultValue={state.values?.amount}
          />
        </Field>
        <Field
          label="Motivo del reembolso"
          htmlFor={id("reason")}
          error={errorFor(state, "reason")}
        >
          <Textarea
            id={id("reason")}
            name="reason"
            rows={2}
            required
            maxLength={1000}
            defaultValue={state.values?.reason}
          />
        </Field>
        <p className="text-xs text-stone-600">
          Se envía una solicitud al procesador. El reembolso queda pendiente y solo se registra en
          el folio cuando el procesador lo confirma. Cancelar una reserva no reembolsa por sí solo.
        </p>
        <Button type="submit" disabled={pending}>
          {pending ? "Solicitando…" : "Confirmar solicitud de reembolso"}
        </Button>
      </form>
    </details>
  );
}

export function VerifyRefundForm({
  reservationId,
  refundId,
}: {
  reservationId: string;
  refundId: string;
}) {
  const { state, formAction, pending, onSubmit } = usePaymentForm(verifyRefundAction);
  return (
    <form action={formAction} onSubmit={onSubmit} aria-label="Verificar reembolso">
      <input type="hidden" name="reservationId" value={reservationId} />
      <input type="hidden" name="refundId" value={refundId} />
      <FinanceAlert state={state} />
      <Button type="submit" variant="ghost" disabled={pending}>
        {pending ? "Verificando…" : "Verificar reembolso"}
      </Button>
    </form>
  );
}
