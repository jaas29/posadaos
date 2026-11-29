"use client";

import { useState } from "react";
import { defaults, policyKeys, type BookingOwnerConfig } from "@/modules/direct-booking/contracts";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Field, Input, Select, Textarea } from "@/ui/field";
import { Section } from "../_lib/shell";
import { useConfigForm } from "../_lib/use-config-form";
import { saveSettings } from "./actions";

const labels = {
  cancellation: "Cancelación",
  deposit: "Depósito y pago",
  checkin: "Horarios de entrada y salida",
  privacy: "Aviso de privacidad",
};

export function BookingSettingsForm({ value }: { value: BookingOwnerConfig }) {
  const settings = value.settings ?? defaults;
  const { state, pending, formAction, onSubmit } = useConfigForm(saveSettings);
  const plan = value.plans.some(({ id }) => id === settings.rate_plan_id)
    ? settings.rate_plan_id!
    : "";
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-5" aria-busy={pending}>
      <input type="hidden" name="revision" value={settings.revision} />
      <Section title="Activación y disponibilidad">
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" name="enabled" defaultChecked={settings.enabled} />
          Habilitar reservas directas
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" name="acknowledge" />
          Confirmo que PosadaOS es la fuente de inventario y que debo gestionar fuera de PosadaOS
          cualquier canal que siga abierto.
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Estado de las reservas nuevas" htmlFor="booking-status">
            <Select id="booking-status" name="status" defaultValue={settings.booking_status}>
              <option value="pending">Pendiente de confirmación por recepción</option>
              <option value="confirmed">Confirmada</option>
            </Select>
          </Field>
          <Field label="Plan de tarifas web (CRC)" htmlFor="booking-plan">
            <Select id="booking-plan" name="plan" defaultValue={plan}>
              <option value="">Seleccione el plan</option>
              {value.plans.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Máximo de habitaciones por reserva" htmlFor="max-rooms">
            <Input
              id="max-rooms"
              type="number"
              name="maxRooms"
              min={1}
              max={8}
              defaultValue={settings.max_rooms}
              required
            />
          </Field>
          <Field label="Máximo de noches por reserva" htmlFor="max-nights">
            <Input
              id="max-nights"
              type="number"
              name="maxNights"
              min={1}
              max={60}
              defaultValue={settings.max_nights}
              required
            />
          </Field>
        </div>
      </Section>
      <Section title="Habitaciones a la venta">
        {value.room_types.length === 0 ? (
          <p>Configure al menos un tipo de habitación activa.</p>
        ) : null}
        {value.room_types.map(({ id, name, active }) => {
          const room = settings.rooms[id];
          return (
            <fieldset className="space-y-3 rounded-control border border-stone-200 p-3" key={id}>
              <legend className="px-1 font-semibold">
                {name}
                {active ? "" : " · inactiva"}
              </legend>
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  name={`${id}-sell`}
                  defaultChecked={active && room?.sell}
                  disabled={!active}
                />
                Vender en la web
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Descripción en español" htmlFor={`${id}-es`}>
                  <Textarea
                    id={`${id}-es`}
                    name={`${id}-es`}
                    defaultValue={room?.es}
                    maxLength={800}
                    rows={2}
                  />
                </Field>
                <Field label="Descripción en inglés" htmlFor={`${id}-en`}>
                  <Textarea
                    id={`${id}-en`}
                    name={`${id}-en`}
                    defaultValue={room?.en}
                    maxLength={800}
                    rows={2}
                  />
                </Field>
              </div>
              <Field label="URL HTTPS de foto (opcional)" htmlFor={`${id}-photo`}>
                <Input
                  type="url"
                  id={`${id}-photo`}
                  name={`${id}-photo`}
                  defaultValue={room?.photo}
                  maxLength={500}
                />
              </Field>
            </fieldset>
          );
        })}
      </Section>
      <Section title="Políticas visibles para el huésped">
        <p className="text-sm text-stone-600">
          Complete ambos idiomas antes de habilitar el enlace.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {(["es", "en"] as const).map((locale) => (
            <fieldset key={locale} className="space-y-3">
              <legend className="mb-3 font-semibold">
                {locale === "es" ? "Español" : "Inglés"}
              </legend>
              {policyKeys.map((key) => (
                <Field key={key} htmlFor={`${locale}-${key}`} label={labels[key]}>
                  <Textarea
                    id={`${locale}-${key}`}
                    name={`${locale}-${key}`}
                    defaultValue={settings.policies[locale][key]}
                    maxLength={2500}
                    rows={3}
                  />
                </Field>
              ))}
            </fieldset>
          ))}
        </div>
      </Section>
      {state.status === "error" ? <Alert tone="error">{state.message}</Alert> : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Guardando…" : "Guardar reservas directas"}
      </Button>
    </form>
  );
}

export function CopyValue({
  label,
  id,
  value,
  multiline = false,
}: {
  label: string;
  id: string;
  value: string;
  multiline?: boolean;
}) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("Copiado.");
    } catch {
      const control = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
      control?.focus();
      control?.select();
      setFeedback("Texto seleccionado. Use el comando de copiar de su navegador.");
    }
  }
  return (
    <div>
      <Field label={label} htmlFor={id}>
        {multiline ? (
          <Textarea id={id} readOnly value={value} rows={2} />
        ) : (
          <Input id={id} readOnly value={value} />
        )}
      </Field>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button variant="secondary" type="button" onClick={copy}>
          Copiar {label.toLowerCase()}
        </Button>
        <span role="status" className="text-sm">
          {feedback}
        </span>
      </div>
    </div>
  );
}
