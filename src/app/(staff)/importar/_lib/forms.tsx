"use client";

import { useEffect, useRef } from "react";
import { FormActions } from "@/ui/workspace";
import { Alert } from "@/ui/alert";
import { Field, Input, Select } from "@/ui/field";
import { useWorkspaceForm } from "../../reservas/_lib/use-workspace-form";
import { applyAction, reconcileAction, uploadAction, type ImportFormState } from "./actions";

type Action = (prev: ImportFormState, formData: FormData) => Promise<ImportFormState>;

function useImportForm(action: Action) {
  // The shared hook is typed for the reservation form state; the shapes are compatible.
  return useWorkspaceForm(action as never, { status: "idle" }) as unknown as {
    state: ImportFormState;
    formAction: (formData: FormData) => void;
    pending: boolean;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
}

function ImportAlert({ state, fieldId }: { state: ImportFormState; fieldId?: string }) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === "error") summary.current?.focus();
  }, [state]);
  if (state.status !== "error") return null;
  return (
    <div ref={summary} tabIndex={-1} data-testid="import-outcome" data-code={state.code ?? ""}>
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

export function UploadForm() {
  const { state, formAction, pending, onSubmit } = useImportForm(uploadAction);
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="space-y-3"
      aria-label="Subir reporte de reservas"
    >
      <ImportAlert state={state} fieldId={state.field === "archivo" ? "archivo" : undefined} />
      <Field
        label="Reporte de reservas (.xlsx)"
        htmlFor="archivo"
        hint="Reporte exportado desde Cloudbeds · .xlsx · máximo 1 MB. Carga privada temporal; no actualiza datos en Cloudbeds."
        error={state.field === "archivo" ? state.message : undefined}
      >
        <Input
          id="archivo"
          name="archivo"
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          required
          className="h-auto py-1.5"
        />
      </Field>
      <FormActions pending={pending} submitLabel="Ver vista previa" pendingLabel="Analizando…" />
    </form>
  );
}

export function ApplyForm({
  token,
  currency,
  categoryMap,
  idempotencyKey,
  importable,
  pendingCurrency,
  latestBookedOn,
}: {
  token: string;
  currency: string | null;
  categoryMap: Record<string, string>;
  idempotencyKey: string;
  importable: number;
  pendingCurrency: number;
  /** Latest booking date in the file (YYYY-MM-DD): the export can't be older. */
  latestBookedOn: string | null;
}) {
  const { state, formAction, pending, onSubmit } = useImportForm(applyAction);
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="space-y-3"
      aria-label="Aplicar importación"
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="moneda" value={currency ?? ""} />
      {Object.entries(categoryMap).map(([key, value]) => (
        <input key={key} type="hidden" name={`cat:${key}`} value={value} />
      ))}
      <ImportAlert state={state} />
      <div className="max-w-xs">
        <Field
          label="Fecha de exportación desde Cloudbeds (opcional)"
          htmlFor="fecha_exportacion"
          hint="Si la conoce, confírmela. Si no, se usa la última fecha de reserva del archivo."
        >
          <Input
            id="fecha_exportacion"
            name="fecha_exportacion"
            type="date"
            min={latestBookedOn ?? undefined}
          />
        </Field>
      </div>
      {pendingCurrency > 0 ? (
        <p className="text-sm text-amber-900">
          Sin moneda confirmada, {pendingCurrency} resumen(es) financiero(s) no se registrarán.
          Podrá volver a importar el mismo archivo con la moneda confirmada: las reservas no se
          duplicarán.
        </p>
      ) : null}
      <FormActions
        pending={pending}
        disabled={importable === 0}
        submitLabel="Aplicar importación"
        pendingLabel="Aplicando…"
      />
    </form>
  );
}

export function ReconcileForm({
  summaryId,
  reference,
  sourceCurrency,
  currencies,
  idempotencyKey,
}: {
  summaryId: string;
  reference: string;
  sourceCurrency: string | null;
  currencies: string[];
  idempotencyKey: string;
}) {
  const { state, formAction, pending, onSubmit } = useImportForm(reconcileAction);
  const v = state.values;
  const id = (name: string) => `${summaryId}-${name}`;
  const errorFor = (name: string) => (state.field === name ? state.message : undefined);
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="space-y-3"
      aria-label={`Conciliar resumen importado · ${reference}`}
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="summaryId" value={summaryId} />
      <ImportAlert state={state} fieldId={state.field ? id(state.field) : undefined} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Field
          label="Moneda confirmada"
          htmlFor={id("currency")}
          hint={
            sourceCurrency
              ? `Registrada al importar: ${sourceCurrency}.`
              : "El origen no indica moneda."
          }
          error={errorFor("currency")}
        >
          <Select
            id={id("currency")}
            name="currency"
            defaultValue={v?.currency ?? sourceCurrency ?? ""}
            required
          >
            <option value="">Seleccione…</option>
            {currencies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Saldo inicial confirmado"
          htmlFor={id("openingAmount")}
          hint="Escríbalo tal como lo reporta el origen (negativo = crédito)."
          error={errorFor("openingAmount")}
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
        <Field label="Motivo" htmlFor={id("reason")} error={errorFor("reason")}>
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
          id={id("confirm")}
          type="checkbox"
          aria-invalid={state.field === "confirm" || undefined}
          aria-describedby={state.field === "confirm" ? id("confirm-error") : undefined}
          name="confirm"
          className="mt-0.5"
          defaultChecked={v?.confirm === "on"}
        />
        <span>
          Confirmo que este saldo coincide exactamente con el saldo reportado por el origen. No se
          calcula a partir del total menos lo pagado.
        </span>
      </label>
      {errorFor("confirm") ? (
        <p id={id("confirm-error")} className="text-sm text-critical">
          {state.message}
        </p>
      ) : null}
      <FormActions
        pending={pending}
        submitLabel="Conciliar y registrar saldo inicial"
        pendingLabel="Conciliando…"
      />
    </form>
  );
}
