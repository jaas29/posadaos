"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { formatLocalDate } from "@/contracts/dates";
import { Alert } from "@/ui/alert";
import type { OpsFormState } from "./form-state";

const CREATE_FIELDS: Record<string, string> = {
  kind: "kind",
  roomId: "roomId",
  dueDate: "dueDate",
  title: "title",
  assigneeMembershipId: "assigneeMembershipId",
  details: "details",
};
export function OpsAlert({
  state,
  fields = CREATE_FIELDS,
}: {
  state: OpsFormState;
  fields?: Record<string, string>;
}) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === "error") summary.current?.focus();
  }, [state]);
  if (state.status !== "error") return null;
  const target = state.field ? fields[state.field] : undefined;
  return (
    <div ref={summary} tabIndex={-1} data-testid="ops-outcome" data-code={state.code ?? ""}>
      <Alert tone="error" title={state.title}>
        <p>{state.message}</p>
        {target ? (
          <a
            href={`#${target}`}
            className="mt-2 inline-block underline"
            onClick={() => document.getElementById(target)?.focus()}
          >
            Revisar el campo indicado
          </a>
        ) : null}
        {state.conflicts?.length ? (
          <ul className="mt-2 list-disc pl-5" data-testid="block-conflicts">
            {state.conflicts.map((c) => (
              <li key={`${c.reservationId}:${c.arrival}`}>
                <Link href={`/reservas/${c.reservationId}`} className="underline" target="_blank">
                  {c.code}
                </Link>{" "}
                · {c.guestName} · {formatLocalDate(c.arrival)} → {formatLocalDate(c.departure)}
                {c.roomId ? "" : " · sin habitación asignada"}
              </li>
            ))}
          </ul>
        ) : null}
      </Alert>
    </div>
  );
}
