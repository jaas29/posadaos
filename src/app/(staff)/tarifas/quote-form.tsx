"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { formatMinor } from "@/modules/rates/money-format";
import { Alert } from "@/ui/alert";
import { FormOutcome } from "./form-outcome";
import { DataTableFrame } from "@/ui/workspace";
import { Button } from "@/ui/button";
import styles from "../folios/_ui/finance.module.css";
import { Field, Input, Select } from "@/ui/field";
import { quoteAction } from "./_lib/actions";
import { RATE_TONE_TITLES, type QuoteFormState } from "./_lib/form";

export function QuoteForm({
  plans,
  roomTypes,
  defaults,
}: {
  plans: { id: string; name: string; currency: string }[];
  roomTypes: { id: string; name: string; maxOccupancy: number }[];
  defaults: { ratePlanId: string; roomTypeId: string; arrival: string; departure: string };
}) {
  const [state, formAction, pending] = useActionState(quoteAction, {
    status: "idle",
  } as QuoteFormState);
  const values = state.values ?? {};
  const value = (name: string, fallback = "") => values[name] ?? fallback;
  const errorFor = (name: string) => (state.field === name ? state.message : undefined);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  };
  const quote = state.quote;

  return (
    <section className={`${styles.section} space-y-4`} aria-labelledby="quote-title">
      <div>
        <h2 id="quote-title" className="text-base font-semibold">
          Cotizar estadía
        </h2>
        <p className="text-sm text-stone-600">
          Una cotización es solo una propuesta: no reserva inventario. Al reservar, el sistema
          vuelve a validar fechas, disponibilidad, tarifas y restricciones.
        </p>
      </div>
      <form onSubmit={onSubmit} action={formAction} className={styles.formGrid}>
        <Field label="Plan" htmlFor="q-plan">
          <Select
            id="q-plan"
            name="ratePlanId"
            defaultValue={value("ratePlanId", defaults.ratePlanId)}
          >
            {plans.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.name} ({plan.currency})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Tipo de habitación" htmlFor="q-type">
          <Select
            id="q-type"
            name="roomTypeId"
            defaultValue={value("roomTypeId", defaults.roomTypeId)}
          >
            {roomTypes.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name} (máx. {type.maxOccupancy})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Llegada" htmlFor="q-arrival" error={errorFor("arrival")}>
          <Input
            id="q-arrival"
            name="arrival"
            type="date"
            required
            defaultValue={value("arrival", defaults.arrival)}
          />
        </Field>
        <Field label="Salida" htmlFor="q-departure" error={errorFor("departure")}>
          <Input
            id="q-departure"
            name="departure"
            type="date"
            required
            defaultValue={value("departure", defaults.departure)}
          />
        </Field>
        <Field label="Adultos" htmlFor="q-adults" error={errorFor("adults")}>
          <Input
            id="q-adults"
            name="adults"
            type="number"
            min={1}
            max={20}
            required
            defaultValue={value("adults", "2")}
          />
        </Field>
        <Field label="Niños" htmlFor="q-children" error={errorFor("children")}>
          <Input
            id="q-children"
            name="children"
            type="number"
            min={0}
            max={20}
            defaultValue={value("children", "0")}
          />
        </Field>
        <div className={styles.full}>
          <Button type="submit" variant="secondary" disabled={pending}>
            {pending ? "Cotizando…" : "Cotizar"}
          </Button>
        </div>
      </form>

      <div aria-live="polite" data-testid="quote-result">
        <FormOutcome
          state={state}
          failed={
            state.status === "error" ||
            quote?.outcome === "restricted" ||
            quote?.outcome === "pending_configuration"
          }
          fieldId={
            state.field
              ? (
                  {
                    arrival: "q-arrival",
                    departure: "q-departure",
                    adults: "q-adults",
                    children: "q-children",
                    ratePlanId: "q-plan",
                    roomTypeId: "q-type",
                  } as Record<string, string>
                )[state.field]
              : undefined
          }
        >
          {state.status === "error" && state.tone ? (
            <Alert tone="error" title={RATE_TONE_TITLES[state.tone]}>
              {state.message}
            </Alert>
          ) : null}
          {quote?.outcome === "restricted" ? (
            <Alert tone="error" title="La estadía no cumple las restricciones">
              <ul className="list-disc pl-5">
                {quote.violations.map((violation, index) => (
                  <li key={index}>{violation.message}</li>
                ))}
              </ul>
            </Alert>
          ) : null}
          {quote?.outcome === "pending_configuration" ? (
            <Alert tone="error" title="Configuración pendiente: no se puede cotizar un precio">
              <ul className="list-disc pl-5">
                {quote.missing.map((item, index) => (
                  <li key={index}>{item.message}</li>
                ))}
              </ul>
            </Alert>
          ) : null}
          {quote?.outcome === "quoted" ? (
            <div className="space-y-2">
              {quote.isFixture ? (
                <p className="text-xs font-medium text-amber-800">
                  Cotización con datos ficticios: no es una tarifa ni política real del hotel.
                </p>
              ) : null}
              <DataTableFrame caption="Detalle de la cotización · no reserva inventario">
                <thead>
                  <tr className="border-b border-stone-200 text-left text-stone-600">
                    <th className="py-1">Noche</th>
                    <th className="py-1 text-right">Habitación</th>
                    <th className="py-1">Componentes</th>
                    <th className="py-1 text-right">Total noche</th>
                  </tr>
                </thead>
                <tbody>
                  {quote.nightly.map((line) => (
                    <tr key={line.date} className="border-b border-stone-100">
                      <td className="py-1">{line.date}</td>
                      <td className="py-1 text-right">
                        {formatMinor(line.room.amountMinor, quote.currency)}
                      </td>
                      <td className="py-1 text-xs text-stone-600">
                        {line.components
                          .map(
                            (c) =>
                              `${c.label}: ${formatMinor(c.amount.amountMinor, quote.currency)}${c.included ? " (incluido)" : ""}`,
                          )
                          .join(" · ") || "—"}
                      </td>
                      <td className="py-1 text-right">
                        {formatMinor(line.total.amountMinor, quote.currency)}
                      </td>
                    </tr>
                  ))}
                  {quote.stayComponents.map((c) => (
                    <tr key={c.code} className="border-b border-stone-100">
                      <td className="py-1" colSpan={3}>
                        {c.label} (por estadía)
                      </td>
                      <td className="py-1 text-right">
                        {formatMinor(c.amount.amountMinor, quote.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTableFrame>
              <dl className={styles.metrics}>
                <div>
                  <dt className="text-stone-500">Habitación</dt>
                  <dd>{formatMinor(quote.roomTotal.amountMinor, quote.currency)}</dd>
                </div>
                <div>
                  <dt className="text-stone-500">Incluido en tarifa</dt>
                  <dd>{formatMinor(quote.includedTotal.amountMinor, quote.currency)}</dd>
                </div>
                <div>
                  <dt className="text-stone-500">Agregado</dt>
                  <dd>{formatMinor(quote.addedTotal.amountMinor, quote.currency)}</dd>
                </div>
                <div>
                  <dt className="text-stone-500">Total ({quote.currency})</dt>
                  <dd className="font-semibold" data-testid="quote-total">
                    {formatMinor(quote.total.amountMinor, quote.currency)}
                  </dd>
                </div>
              </dl>
              <p className="text-xs text-stone-500">
                Revisión del plan {quote.ratePlanRevision} · {quote.nights} noche(s) · no reserva
                inventario.
              </p>
            </div>
          ) : null}
        </FormOutcome>
      </div>
    </section>
  );
}
