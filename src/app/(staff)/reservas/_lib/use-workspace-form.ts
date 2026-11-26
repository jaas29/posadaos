"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import type { WorkspaceFormState } from "./form-state";

type Action = (previous: WorkspaceFormState, formData: FormData) => Promise<WorkspaceFormState>;

/**
 * useActionState without React's automatic form reset: with JavaScript the submission is
 * dispatched manually so every field keeps what the user typed after a rejection. Without
 * JavaScript the form still posts to the server action (values return through state).
 */
export function useWorkspaceForm(action: Action, initial: WorkspaceFormState) {
  const [state, formAction, pending] = useActionState(action, initial);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  };
  return { state, formAction, pending, onSubmit };
}
