"use client";

import { useActionState } from "react";
import { Button } from "@/ui/button";
import { linkThreadAction } from "../_lib/actions";
import type { MessagingFormState } from "../_lib/form-state";

/** One explicit "link this guest" button per search result (no stay is linked yet). */
export function LinkGuestForm({
  idempotencyKey,
  threadId,
  revision,
  guestId,
  label,
}: {
  idempotencyKey: string;
  threadId: string;
  revision: number;
  guestId: string;
  label: string;
}) {
  const [state, formAction, pending] = useActionState<MessagingFormState, FormData>(
    linkThreadAction,
    { status: "idle" },
  );
  return (
    <form action={formAction} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="threadId" value={threadId} />
      <input type="hidden" name="expectedRevision" value={revision} />
      <input type="hidden" name="guestId" value={guestId} />
      <span className="min-w-0 break-words">{label}</span>
      <Button
        type="submit"
        variant="secondary"
        disabled={pending}
        aria-label={`Vincular a ${label}`}
      >
        Vincular
      </Button>
      {state.status === "error" ? (
        <span role="alert" className="text-xs text-red-700">
          {state.message}
        </span>
      ) : null}
    </form>
  );
}
