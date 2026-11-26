"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** Only manages result focus; server actions continue to own validation and writes. */
export function FormOutcome({
  state,
  failed,
  fieldId,
  children,
}: {
  state: object;
  failed: boolean;
  fieldId?: string;
  children: ReactNode;
}) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failed) summary.current?.focus();
  }, [state, failed]);
  return (
    <div ref={summary} tabIndex={-1}>
      {children}
      {failed && fieldId ? (
        <a className="mt-2 block text-sm underline" href={`#${fieldId}`}>
          Revisar el campo indicado
        </a>
      ) : null}
    </div>
  );
}
