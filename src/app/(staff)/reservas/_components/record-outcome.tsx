"use client";

import { useEffect, useRef, type HTMLAttributes, type ReactNode } from "react";
import type { WorkspaceFormState } from "../_lib/form-state";

/** Route-local focus boundary; the existing alert retains the server's exact outcome. */
export function RecordOutcome({
  state,
  fieldId,
  children,
  ...props
}: {
  state: WorkspaceFormState;
  fieldId?: string;
  children: ReactNode;
} & HTMLAttributes<HTMLDivElement>) {
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === "error") outcome.current?.focus();
  }, [state]);
  return (
    <div
      {...props}
      ref={outcome}
      role={state.status === "error" ? "region" : undefined}
      tabIndex={state.status === "error" ? -1 : undefined}
      aria-label={state.status === "error" ? "Resultado del formulario" : undefined}
    >
      {children}
      {state.status === "error" && fieldId ? (
        <a
          href={`#${fieldId}`}
          className="mt-2 inline-block text-sm text-brand-700 underline"
          onClick={() => document.getElementById(fieldId)?.focus()}
        >
          Revisar el campo indicado
        </a>
      ) : null}
    </div>
  );
}
