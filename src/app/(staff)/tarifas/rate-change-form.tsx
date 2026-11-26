"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { Alert } from "@/ui/alert";
import { FormOutcome } from "./form-outcome";
import { Button } from "@/ui/button";
import styles from "../folios/_ui/finance.module.css";
import { Field, Input, Select, Textarea } from "@/ui/field";
import { changeRatesAction } from "./_lib/actions";
import { CLEAR_TOKEN, RATE_TONE_TITLES, type RateChangeFormState } from "./_lib/form";

const WEEKDAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

export function RateChangeForm({
  ratePlanId,
  roomTypeId,
  roomTypeName,
  currency,
  revision,
  firstNight,
  lastNight,
  idempotencyKey,
}: {
  ratePlanId: string;
  roomTypeId: string;
  roomTypeName: string;
  currency: string;
  revision: number;
  firstNight: string;
  lastNight: string;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState(changeRatesAction, {
    status: "idle",
  } as RateChangeFormState);
  const [expectedRevision, setExpectedRevision] = useState(revision);
  // After a successful save the next edit builds on the saved revision (adjusting state
  // during render, React's documented pattern for deriving from a new action result).
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    if (state.status === "saved" && state.currentRevision !== undefined) {
      setExpectedRevision(state.currentRevision);
    }
  }
  const values = state.values ?? {};
  const errorFor = (name: string) => (state.field === name ? state.message : undefined);
  const value = (name: string, fallback = "") => values[name] ?? fallback;
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  };
  const effectiveRevision = expectedRevision;

  return (
    <form
      onSubmit={onSubmit}
      action={formAction}
      className={`${styles.section} space-y-4`}
      id="cambiar"
      aria-label="Cambiar tarifas y restricciones"
    >
      <input type="hidden" name="ratePlanId" value={ratePlanId} />
      <input type="hidden" name="roomTypeId" value={roomTypeId} />
      <input type="hidden" name="expectedRevision" value={effectiveRevision} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <div>
        <h2 className="text-base font-semibold">Cambiar tarifas y restricciones</h2>
        <p className="text-sm text-stone-600">
          {roomTypeName} · montos en {currency}. Deje un campo vacío para no cambiarlo; escriba «
          {CLEAR_TOKEN}» para quitar un límite o el precio. Las reservas ya aceptadas conservan su
          precio.
        </p>
      </div>

      <div aria-live="polite">
        <FormOutcome state={state} failed={state.status === "error"} fieldId={state.field}>
          {state.status === "saved" && state.saved ? (
            <Alert tone="success" title="Cambio guardado">
              {state.saved.replayed ? "Este envío ya se había guardado. " : ""}
              {state.saved.nights} noche(s) actualizadas; revisión {state.saved.revision}.
            </Alert>
          ) : null}
          {state.status === "error" && state.tone ? (
            <Alert tone="error" title={RATE_TONE_TITLES[state.tone]}>
              <p>{state.message}</p>
              {state.tone === "stale" && state.currentRevision !== undefined ? (
                <p className="mt-2">
                  Revisión actual: {state.currentRevision}. Recargue la tabla para ver los valores
                  vigentes o{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={() => setExpectedRevision(state.currentRevision!)}
                  >
                    aplicar mi cambio sobre la revisión {state.currentRevision}
                  </button>
                  .
                </p>
              ) : null}
            </Alert>
          ) : null}
        </FormOutcome>
      </div>

      <div className={styles.fields}>
        <Field label="Primera noche" htmlFor="firstNight" error={errorFor("firstNight")}>
          <Input
            id="firstNight"
            name="firstNight"
            type="date"
            required
            defaultValue={value("firstNight", firstNight)}
          />
        </Field>
        <Field label="Última noche (incluida)" htmlFor="lastNight" error={errorFor("lastNight")}>
          <Input
            id="lastNight"
            name="lastNight"
            type="date"
            required
            defaultValue={value("lastNight", lastNight)}
          />
        </Field>
      </div>

      <fieldset>
        <legend className="text-sm font-medium text-stone-700">
          Días de la semana (vacío = todos)
        </legend>
        <div className="mt-1 flex flex-wrap gap-3 text-sm">
          {WEEKDAYS.map((label, day) => (
            <label key={label} className="flex items-center gap-1">
              <input
                type="checkbox"
                name="weekdays"
                value={day}
                defaultChecked={(values.weekdays ?? "").split(",").includes(String(day))}
              />
              {label}
            </label>
          ))}
        </div>
        {errorFor("weekdays") ? (
          <p className="text-xs text-red-700">{errorFor("weekdays")}</p>
        ) : null}
      </fieldset>

      <div className={styles.formGrid}>
        <Field label={`Tarifa por noche (${currency})`} htmlFor="amount" error={errorFor("amount")}>
          <Input id="amount" name="amount" inputMode="decimal" defaultValue={value("amount")} />
        </Field>
        <Field label="Adulto adicional" htmlFor="extraAdult" error={errorFor("extraAdult")}>
          <Input
            id="extraAdult"
            name="extraAdult"
            inputMode="decimal"
            defaultValue={value("extraAdult")}
          />
        </Field>
        <Field label="Niño adicional" htmlFor="extraChild" error={errorFor("extraChild")}>
          <Input
            id="extraChild"
            name="extraChild"
            inputMode="decimal"
            defaultValue={value("extraChild")}
          />
        </Field>
        <Field
          label="Personas incluidas"
          htmlFor="includedOccupancy"
          error={errorFor("includedOccupancy")}
        >
          <Input
            id="includedOccupancy"
            name="includedOccupancy"
            inputMode="numeric"
            defaultValue={value("includedOccupancy")}
          />
        </Field>
        <Field label="Estadía mínima (noches)" htmlFor="minStay" error={errorFor("minStay")}>
          <Input id="minStay" name="minStay" inputMode="numeric" defaultValue={value("minStay")} />
        </Field>
        <Field label="Estadía máxima (noches)" htmlFor="maxStay" error={errorFor("maxStay")}>
          <Input id="maxStay" name="maxStay" inputMode="numeric" defaultValue={value("maxStay")} />
        </Field>
        <Field
          label="Ocupación máxima de la regla"
          htmlFor="maxOccupancy"
          error={errorFor("maxOccupancy")}
        >
          <Input
            id="maxOccupancy"
            name="maxOccupancy"
            inputMode="numeric"
            defaultValue={value("maxOccupancy")}
          />
        </Field>
        {(
          [
            ["stopSell", "Cerrado a la venta"],
            ["closedToArrival", "Cerrado a la llegada"],
            ["closedToDeparture", "Cerrado a la salida"],
          ] as const
        ).map(([name, label]) => (
          <Field key={name} label={label} htmlFor={name} error={errorFor(name)}>
            <Select id={name} name={name} defaultValue={value(name)}>
              <option value="">Sin cambio</option>
              <option value="si">Sí</option>
              <option value="no">No</option>
            </Select>
          </Field>
        ))}
      </div>

      <Field
        label="Motivo del cambio"
        htmlFor="reason"
        hint="Obligatorio. Queda en el historial de tarifas."
        error={errorFor("reason")}
      >
        <Textarea
          id="reason"
          name="reason"
          rows={2}
          required
          minLength={3}
          defaultValue={value("reason")}
        />
      </Field>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? "Guardando…" : "Guardar cambio"}
        </Button>
        <span className="text-xs text-stone-500">Revisión esperada: {effectiveRevision}</span>
      </div>
    </form>
  );
}
