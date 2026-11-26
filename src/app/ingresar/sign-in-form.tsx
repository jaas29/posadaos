"use client";

import { useActionState, useEffect, useRef } from "react";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Field, Input } from "@/ui/field";
import { signIn, type SignInState } from "./actions";

export function SignInForm() {
  const [state, action, pending] = useActionState<SignInState, FormData>(signIn, {});
  const errorSummary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.error) errorSummary.current?.focus();
  }, [state]);
  return (
    <form action={action} className="space-y-5" aria-busy={pending} noValidate>
      {state.error ? (
        <div ref={errorSummary} tabIndex={-1} id="sign-in-error">
          <Alert tone="error">{state.error}</Alert>
        </div>
      ) : null}
      <Field label="Correo electrónico" htmlFor="email">
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          aria-describedby={state.error ? "sign-in-error" : undefined}
          required
          defaultValue={state.email}
        />
      </Field>
      <Field label="Contraseña" htmlFor="password">
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          aria-describedby={state.error ? "sign-in-error" : undefined}
          required
        />
      </Field>
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Ingresando…" : "Ingresar"}
      </Button>
    </form>
  );
}
