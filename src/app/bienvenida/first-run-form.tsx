"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from "react";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Field, Input, Select } from "@/ui/field";
import { submitFirstRun } from "./actions";

export function FirstRunForm() {
  const [state, action, pending] = useActionState(submitFirstRun, {});
  const errorSummary = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.error) errorSummary.current?.focus();
  }, [state]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    for (const name of ["password", "token"]) {
      const input = event.currentTarget.elements.namedItem(name);
      if (input instanceof HTMLInputElement) input.value = "";
    }
    startTransition(() => action(data));
  }

  return (
    <form action={action} onSubmit={onSubmit} className="space-y-6" aria-busy={pending}>
      {state.error ? (
        <div ref={errorSummary} tabIndex={-1}>
          <Alert tone="error">{state.error}</Alert>
        </div>
      ) : null}
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-base font-semibold">Propietario</legend>
        <Field label="Nombre del propietario" htmlFor="display_name">
          <Input
            id="display_name"
            name="display_name"
            autoComplete="name"
            maxLength={120}
            required
          />
        </Field>
        <Field label="Correo electrónico" htmlFor="email">
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            maxLength={254}
            required
          />
        </Field>
        <Field label="Contraseña" htmlFor="password" hint="Al menos 12 caracteres.">
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
          />
        </Field>
        <Field label="Token de configuración" htmlFor="token">
          <Input id="token" name="token" type="password" autoComplete="off" required />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-base font-semibold">Propiedad</legend>
        <Field label="Nombre de la propiedad" htmlFor="name">
          <Input id="name" name="name" maxLength={200} required />
        </Field>
        <Field
          label="Identificador (slug)"
          htmlFor="slug"
          hint="Use letras minúsculas, números y guiones."
        >
          <Input
            id="slug"
            name="slug"
            placeholder="hotel-demo-volcan"
            autoCapitalize="none"
            minLength={2}
            maxLength={64}
            required
          />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Zona horaria" htmlFor="timezone">
            <Input
              id="timezone"
              name="timezone"
              defaultValue="America/Costa_Rica"
              autoCapitalize="none"
              required
            />
          </Field>
        </div>
        <Field
          label="Moneda predeterminada"
          htmlFor="currency"
          hint="Código de tres letras, como CRC o USD."
        >
          <Input id="currency" name="currency" minLength={3} maxLength={3} required />
        </Field>
        <Field label="Decimales de la moneda" htmlFor="scale">
          <Select id="scale" name="scale" defaultValue="2">
            {[0, 1, 2, 3].map((scale) => (
              <option value={scale} key={scale}>
                {scale}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Hora de entrada" htmlFor="check_in">
          <Input id="check_in" name="check_in" type="time" defaultValue="15:00" required />
        </Field>
        <Field label="Hora de salida" htmlFor="check_out">
          <Input id="check_out" name="check_out" type="time" defaultValue="11:00" required />
        </Field>
      </fieldset>
      <p className="text-sm text-stone-600">
        Después de ingresar, agregue los tipos de habitación y las habitaciones en Configuración.
      </p>
      <Button type="submit" disabled={pending}>
        {pending ? "Creando propiedad…" : "Crear propiedad e ir a ingresar"}
      </Button>
    </form>
  );
}
