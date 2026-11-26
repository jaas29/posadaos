"use client";

import { useEffect, useRef, useState } from "react";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import styles from "../_ui/finance.module.css";
import { Field, Input, Select, Textarea } from "@/ui/field";
import { useWorkspaceForm } from "../../reservas/_lib/use-workspace-form";
import {
  openFolioAction,
  postEntryAction,
  reconcileImportAction,
  reverseEntryAction,
} from "./actions";
import type { FinanceFormState } from "./form-state";

type Action = (prev: FinanceFormState, formData: FormData) => Promise<FinanceFormState>;
type Kind = "charge" | "tax" | "payment" | "refund" | "adjustment";

function useFinanceForm(action: Action) {
  // The shared hook is typed for the reservation form state; the shapes are compatible.
  return useWorkspaceForm(action as never, { status: "idle" }) as unknown as {
    state: FinanceFormState;
    formAction: (formData: FormData) => void;
    pending: boolean;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
}

const errorFor = (state: FinanceFormState, name: string) =>
  state.field === name ? state.message : undefined;

export function FinanceAlert({ state, fieldId }: { state: FinanceFormState; fieldId?: string }) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === "error") summary.current?.focus();
  }, [state]);
  if (state.status !== "error") return null;
  return (
    <div ref={summary} tabIndex={-1} data-testid="finance-outcome" data-code={state.code ?? ""}>
      <Alert tone="error" title={state.title}>
        {state.message}
        {fieldId ? (
          <a className="mt-2 block underline" href={`#${fieldId}`}>
            Revisar el campo indicado
          </a>
        ) : null}
      </Alert>
    </div>
  );
}

const KIND_OPTIONS: Record<Kind, string> = {
  charge: "Cargo (aumenta el saldo)",
  tax: "Impuesto (aumenta el saldo)",
  payment: "Pago recibido (disminuye el saldo)",
  refund: "Reembolso entregado (aumenta el saldo)",
  adjustment: "Ajuste (con dirección explícita)",
};

export function OpenFolioForm({
  reservationId,
  currencies,
  idempotencyKey,
}: {
  reservationId: string;
  currencies: string[];
  idempotencyKey: string;
}) {
  const { state, formAction, pending, onSubmit } = useFinanceForm(openFolioAction);
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="flex flex-wrap items-end gap-3"
      aria-label="Abrir folio"
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="reservationId" value={reservationId} />
      <div className="w-full">
        <FinanceAlert
          state={state}
          fieldId={state.field === "currency" ? "open-currency" : undefined}
        />
      </div>
      <Field label="Moneda del folio" htmlFor="open-currency" error={errorFor(state, "currency")}>
        <Select
          id="open-currency"
          name="currency"
          defaultValue={state.values?.currency ?? currencies[0]}
        >
          {currencies.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Abriendo…" : "Abrir folio"}
      </Button>
    </form>
  );
}

export function PostEntryForm({
  reservationId,
  folioId,
  currency,
  scale,
  kinds,
  idempotencyKey,
}: {
  reservationId: string;
  folioId: string;
  currency: string;
  scale: number;
  kinds: Kind[];
  idempotencyKey: string;
}) {
  const { state, formAction, pending, onSubmit } = useFinanceForm(postEntryAction);
  const v = state.values;
  const [kind, setKind] = useState<Kind>((v?.kind as Kind) ?? kinds[0] ?? "charge");
  const [method, setMethod] = useState(v?.paymentMethod ?? "cash");
  const isMoney = kind === "payment" || kind === "refund";
  const id = (name: string) => `${folioId}-${name}`;
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="space-y-3"
      aria-label={`Registrar movimiento en folio ${currency}`}
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="reservationId" value={reservationId} />
      <input type="hidden" name="folioId" value={folioId} />
      <input type="hidden" name="currency" value={currency} />
      <FinanceAlert
        state={state}
        fieldId={
          state.field
            ? id(
                state.field === "amountMinor"
                  ? "amount"
                  : state.field === "openingAmountMinor"
                    ? "openingAmount"
                    : state.field === "confirmedCurrency"
                      ? "currency"
                      : state.field,
              )
            : undefined
        }
      />
      <div className={styles.formGrid}>
        <Field label="Tipo de movimiento" htmlFor={id("kind")} error={errorFor(state, "kind")}>
          <Select
            id={id("kind")}
            name="kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {KIND_OPTIONS[k]}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={`Monto (${currency})`}
          htmlFor={id("amount")}
          hint={scale === 0 ? "Sin decimales." : `Positivo, hasta ${scale} decimales (ej. 125,50).`}
          error={errorFor(state, "amount") ?? errorFor(state, "amountMinor")}
        >
          <Input
            id={id("amount")}
            name="amount"
            inputMode="decimal"
            required
            autoComplete="off"
            defaultValue={v?.amount}
          />
        </Field>
        {kind === "adjustment" ? (
          <Field label="Dirección" htmlFor={id("direction")} error={errorFor(state, "direction")}>
            <Select id={id("direction")} name="direction" defaultValue={v?.direction ?? ""}>
              <option value="">Seleccione…</option>
              <option value="increase">Aumenta el saldo del huésped</option>
              <option value="decrease">Disminuye el saldo del huésped</option>
            </Select>
          </Field>
        ) : null}
        {isMoney ? (
          <Field
            label="Medio"
            htmlFor={id("paymentMethod")}
            error={errorFor(state, "paymentMethod")}
          >
            <Select
              id={id("paymentMethod")}
              name="paymentMethod"
              value={method}
              onChange={(e) => setMethod(e.target.value)}
            >
              <option value="cash">Efectivo</option>
              <option value="bank">Transferencia bancaria</option>
              <option value="external">Externo (con comprobante)</option>
            </Select>
          </Field>
        ) : null}
        {isMoney ? (
          <Field
            label="Referencia del comprobante"
            htmlFor={id("sourceReference")}
            hint={method === "external" ? "Obligatoria para medios externos." : "Opcional."}
            error={errorFor(state, "sourceReference")}
          >
            <Input
              id={id("sourceReference")}
              name="sourceReference"
              maxLength={200}
              defaultValue={v?.sourceReference}
            />
          </Field>
        ) : null}
      </div>
      <div className={styles.fields}>
        <Field
          label="Descripción"
          htmlFor={id("description")}
          error={errorFor(state, "description")}
        >
          <Input
            id={id("description")}
            name="description"
            required
            maxLength={300}
            defaultValue={v?.description}
          />
        </Field>
        <Field label="Motivo" htmlFor={id("reason")} error={errorFor(state, "reason")}>
          <Input
            id={id("reason")}
            name="reason"
            required
            maxLength={1000}
            defaultValue={v?.reason}
          />
        </Field>
      </div>
      {kind === "payment" ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="isDeposit" defaultChecked={v?.isDeposit === "on"} />
          Es un depósito (pago anticipado)
        </label>
      ) : null}
      {isMoney ? (
        <p className="text-xs text-stone-600">
          Registra un {kind === "payment" ? "pago" : "reembolso"} que ya ocurrió fuera del sistema.
          No se cobra ni se devuelve dinero a través de ningún proveedor.
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Registrando…" : "Registrar movimiento"}
      </Button>
    </form>
  );
}

export function ReverseEntryForm({
  reservationId,
  folioId,
  entryId,
  label,
  idempotencyKey,
}: {
  reservationId: string;
  folioId: string;
  entryId: string;
  label: string;
  idempotencyKey: string;
}) {
  const { state, formAction, pending, onSubmit } = useFinanceForm(reverseEntryAction);
  return (
    <details className="text-sm" open={state.status === "error"}>
      <summary className="cursor-pointer text-brand-700 underline">Revertir</summary>
      <form
        action={formAction}
        onSubmit={onSubmit}
        className="mt-2 w-64 max-w-full space-y-3"
        aria-label={`Revertir ${label}`}
      >
        <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
        <input type="hidden" name="reservationId" value={reservationId} />
        <input type="hidden" name="folioId" value={folioId} />
        <input type="hidden" name="entryId" value={entryId} />
        <FinanceAlert
          state={state}
          fieldId={state.field === "reason" ? `reverse-${entryId}` : undefined}
        />
        <Field
          label="Motivo de la reversión"
          htmlFor={`reverse-${entryId}`}
          error={errorFor(state, "reason")}
        >
          <Textarea
            id={`reverse-${entryId}`}
            name="reason"
            rows={2}
            required
            maxLength={1000}
            defaultValue={state.values?.reason}
          />
        </Field>
        <p className="text-xs text-stone-600">
          Se agrega un movimiento que anula exactamente el original. El original no se borra.
        </p>
        <Button type="submit" variant="secondary" disabled={pending}>
          {pending ? "Revirtiendo…" : "Confirmar reversión"}
        </Button>
      </form>
    </details>
  );
}

export function ReconcileImportForm({
  reservationId,
  summaryId,
  sourceCurrency,
  currencies,
  idempotencyKey,
}: {
  reservationId: string;
  summaryId: string;
  sourceCurrency: string | null;
  currencies: { currency: string; scale: number }[];
  idempotencyKey: string;
}) {
  const { state, formAction, pending, onSubmit } = useFinanceForm(reconcileImportAction);
  const v = state.values;
  const id = (name: string) => `${summaryId}-${name}`;
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="space-y-3"
      aria-label="Conciliar saldo importado"
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="reservationId" value={reservationId} />
      <input type="hidden" name="summaryId" value={summaryId} />
      <FinanceAlert
        state={state}
        fieldId={
          state.field
            ? id(
                state.field === "amountMinor"
                  ? "amount"
                  : state.field === "openingAmountMinor"
                    ? "openingAmount"
                    : state.field === "confirmedCurrency"
                      ? "currency"
                      : state.field,
              )
            : undefined
        }
      />
      <div className={styles.formGrid}>
        <Field
          label="Moneda confirmada"
          htmlFor={id("currency")}
          hint={
            sourceCurrency ? `La fuente indica ${sourceCurrency}.` : "La fuente no indica moneda."
          }
          error={errorFor(state, "currency") ?? errorFor(state, "confirmedCurrency")}
        >
          <Select id={id("currency")} name="currency" defaultValue={v?.currency ?? ""} required>
            <option value="">Seleccione…</option>
            {currencies.map((c) => (
              <option key={c.currency} value={c.currency}>
                {c.currency}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Saldo inicial confirmado"
          htmlFor={id("openingAmount")}
          hint="Escríbalo tal como lo reporta la fuente (negativo = crédito)."
          error={errorFor(state, "openingAmount") ?? errorFor(state, "openingAmountMinor")}
        >
          <Input
            id={id("openingAmount")}
            name="openingAmount"
            inputMode="decimal"
            required
            autoComplete="off"
            defaultValue={v?.openingAmount}
          />
        </Field>
        <Field label="Motivo" htmlFor={id("reason")} error={errorFor(state, "reason")}>
          <Input
            id={id("reason")}
            name="reason"
            required
            maxLength={1000}
            defaultValue={v?.reason}
          />
        </Field>
      </div>
      <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
        <input
          type="checkbox"
          name="confirm"
          className="mt-0.5"
          defaultChecked={v?.confirm === "on"}
        />
        <span>
          Confirmo que este saldo coincide exactamente con el saldo reportado por la fuente. No se
          calcula a partir del total menos lo pagado.
        </span>
      </label>
      <Button type="submit" disabled={pending}>
        {pending ? "Conciliando…" : "Conciliar y registrar saldo inicial"}
      </Button>
    </form>
  );
}
