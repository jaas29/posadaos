"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import type { ConfigFormState } from "./form-state";

export type ConfigAction = (prev: ConfigFormState, formData: FormData) => Promise<ConfigFormState>;

/** useActionState without React's automatic reset, so a rejected form keeps its values. */
export function useConfigForm(action: ConfigAction) {
  const [state, formAction, pending] = useActionState(action, { status: "idle" });
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  };
  return { state, formAction, pending, onSubmit };
}
