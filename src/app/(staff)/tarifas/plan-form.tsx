"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { Alert } from "@/ui/alert";
import { FormOutcome } from "./form-outcome";
import { Button } from "@/ui/button";
import styles from "../folios/_ui/finance.module.css";
import { Field, Input, Select, Textarea } from "@/ui/field";
import { configurePlanAction } from "./_lib/actions";
import { MAX_CHARGE_ROWS, RATE_TONE_TITLES, type PlanFormState } from "./_lib/form";

export interface PlanFormDefaults {
  ratePlanId?: string;
  revision?: number;
  code: string;
  name: string;
  currency: string;
  chargesStatus: "configured" | "pending";
  stayLengthBasis: "arrival_night" | "every_night";
  /** Display values: percentage ("13") or decimal amount ("12.50"). */
  charges: {
    code: string;
    label: string;
    kind: string;
    included: boolean;
    calculation: string;
    value: string;
  }[];
}

const CALCULATIONS = [
  ["percent_of_room", "% de la habitación por noche"],
  ["fixed_per_night", "Monto fijo por noche"],
  ["fixed_per_person_night", "Monto fijo por persona y noche"],
  ["fixed_per_stay", "Monto fijo por estadía"],
] as const;

export function PlanForm({
  defaults,
  idempotencyKey,
}: {
  defaults: PlanFormDefaults;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState(configurePlanAction, {
    status: "idle",
  } as PlanFormState);
  const values = state.values ?? {};
  const editing = Boolean(defaults.ratePlanId);
  const value = (name: string, fallback = "") => values[name] ?? fallback;
  const errorFor = (name: string) => (state.field === name ? state.message : undefined);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  };
  const [revision, setRevision] = useState(defaults.revision);
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    if (state.currentRevision !== undefined && state.status === "saved")
      setRevision(state.currentRevision);
  }

  return (
    <form
      onSubmit={onSubmit}
      action={formAction}
      className="space-y-4"
      aria-label={editing ? "Configurar plan" : "Crear plan"}
    >
      {editing ? <input type="hidden" name="ratePlanId" value={defaults.ratePlanId} /> : null}
      <input type="hidden" name="expectedRevision" value={revision ?? ""} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <div aria-live="polite">
        <FormOutcome
          state={state}
          failed={state.status === "error"}
          fieldId={
            state.field?.startsWith("charge.")
              ? `p-${state.field.replaceAll(".", "-")}`
              : state.field === "charges"
                ? "plan-charges"
                : state.field
                  ? (
                      {
                        code: "p-code",
                        name: "p-name",
                        currency: "p-currency",
                        chargesStatus: "p-status",
                        stayLengthBasis: "p-basis",
                        reason: "p-reason",
                      } as Record<string, string>
                    )[state.field]
                  : undefined
          }
        >
          {state.status === "saved" && state.saved ? (
            <Alert tone="success" title={state.saved.created ? "Plan creado" : "Plan actualizado"}>
              Revisión {state.saved.revision}. Recargue la página para verlo en la tabla.
            </Alert>
          ) : null}
          {state.status === "error" && state.tone ? (
            <Alert tone="error" title={RATE_TONE_TITLES[state.tone]}>
              {state.message}
            </Alert>
          ) : null}
        </FormOutcome>
      </div>
      <div className={styles.formGrid}>
        <Field label="Código del plan" htmlFor="p-code" error={errorFor("code")}>
          <Input id="p-code" name="code" required defaultValue={value("code", defaults.code)} />
        </Field>
        <Field label="Nombre del plan" htmlFor="p-name" error={errorFor("name")}>
          <Input id="p-name" name="name" required defaultValue={value("name", defaults.name)} />
        </Field>
        <Field
          label="Moneda (ISO)"
          htmlFor="p-currency"
          hint={
            editing ? "No se puede cambiar: cree otro plan." : "Explícita; no se toma de otro plan."
          }
          error={errorFor("currency")}
        >
          <Input
            id="p-currency"
            name="currency"
            required
            maxLength={3}
            readOnly={editing}
            defaultValue={value("currency", defaults.currency)}
          />
        </Field>
        <Field label="Impuestos y cargos" htmlFor="p-status" error={errorFor("chargesStatus")}>
          <Select
            id="p-status"
            name="chargesStatus"
            defaultValue={value("chargesStatus", defaults.chargesStatus)}
          >
            <option value="pending">Pendiente de confirmar (no cotiza)</option>
            <option value="configured">Confirmados por el propietario</option>
          </Select>
        </Field>
        <Field label="Estadía mín./máx. según" htmlFor="p-basis">
          <Select
            id="p-basis"
            name="stayLengthBasis"
            defaultValue={value("stayLengthBasis", defaults.stayLengthBasis)}
          >
            <option value="arrival_night">Regla de la noche de llegada</option>
            <option value="every_night">La regla más estricta de cada noche</option>
          </Select>
        </Field>
      </div>

      <fieldset
        id="plan-charges"
        tabIndex={-1}
        aria-describedby={state.field === "charges" ? "plan-charges-error" : undefined}
        className="space-y-2"
      >
        <legend className="text-sm font-medium text-stone-700">
          Componentes de impuestos y cargos
        </legend>
        {errorFor("charges") ? (
          <p id="plan-charges-error" className="text-xs text-red-700">
            {errorFor("charges")}
          </p>
        ) : null}
        {Array.from({ length: MAX_CHARGE_ROWS }, (_, index) => {
          const charge = defaults.charges[index];
          const name = (field: string) => `charge.${index}.${field}`;
          return (
            <div key={index} className={styles.componentRow}>
              <input
                type="hidden"
                name={name("code")}
                value={value(name("code"), charge?.code ?? "")}
              />
              <Input
                aria-label={`Nombre del componente ${index + 1}`}
                id={`p-charge-${index}-label`}
                name={name("label")}
                placeholder="Nombre"
                defaultValue={value(name("label"), charge?.label ?? "")}
              />
              <Select
                aria-label={`Tipo del componente ${index + 1}`}
                id={`p-charge-${index}-kind`}
                name={name("kind")}
                defaultValue={value(name("kind"), charge?.kind ?? "tax")}
              >
                <option value="tax">Impuesto</option>
                <option value="fee">Cargo</option>
              </Select>
              <Select
                aria-label={`Cálculo del componente ${index + 1}`}
                id={`p-charge-${index}-calculation`}
                name={name("calculation")}
                className="col-span-2"
                defaultValue={value(name("calculation"), charge?.calculation ?? "percent_of_room")}
              >
                {CALCULATIONS.map(([calc, label]) => (
                  <option key={calc} value={calc}>
                    {label}
                  </option>
                ))}
              </Select>
              <Input
                aria-label={`Valor del componente ${index + 1}`}
                aria-invalid={state.field === name("value") || undefined}
                id={`p-charge-${index}-value`}
                aria-describedby={
                  state.field === name("value") ? "plan-component-error" : undefined
                }
                name={name("value")}
                placeholder="% o monto"
                inputMode="decimal"
                defaultValue={value(name("value"), charge?.value ?? "")}
              />
              <Select
                aria-label={`Incluido en tarifa, componente ${index + 1}`}
                id={`p-charge-${index}-included`}
                name={name("included")}
                defaultValue={value(name("included"), charge?.included ? "si" : "no")}
              >
                <option value="no">Se agrega</option>
                <option value="si">Incluido en la tarifa</option>
              </Select>
            </div>
          );
        })}
        {state.field?.startsWith("charge.") ? (
          <p id="plan-component-error" className="text-xs text-red-700">
            {state.message}
          </p>
        ) : null}
        <p className="text-xs text-stone-500">
          Los porcentajes se aplican solo a la tarifa de habitación de cada noche y se redondean por
          noche y componente (mitad hacia arriba). Un componente incluido se extrae de la tarifa;
          uno agregado se suma. No se inventan reglas fiscales: configure solo lo que el hotel
          confirme.
        </p>
      </fieldset>

      <Field label="Motivo" htmlFor="p-reason" error={errorFor("reason")}>
        <Textarea
          id="p-reason"
          name="reason"
          rows={2}
          required
          minLength={3}
          defaultValue={value("reason")}
        />
      </Field>
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Guardando…" : editing ? "Guardar configuración" : "Crear plan"}
      </Button>
    </form>
  );
}
