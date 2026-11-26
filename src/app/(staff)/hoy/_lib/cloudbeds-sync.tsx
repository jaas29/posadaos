"use client";

import { useActionState } from "react";
import { cn } from "@/ui/cn";
import { Button } from "@/ui/button";
import { syncCloudbedsAction, type SyncState } from "./sync-action";

const INITIAL: SyncState = { tone: null, message: "" };

/** Syncing only happens when someone presses the button; there is no background polling. */
export function CloudbedsSync({
  canSync,
  isTest,
  lastSync,
  lastError,
}: {
  canSync: boolean;
  isTest: boolean;
  lastSync: string | null;
  lastError: string | null;
}) {
  const [state, action, pending] = useActionState(() => syncCloudbedsAction(), INITIAL);
  return (
    <section
      aria-label="Sincronización con Cloudbeds"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-y border-stone-200 bg-white px-4 py-2.5 text-[13.5px]"
    >
      <span className="font-semibold">Cloudbeds</span>
      {isTest ? (
        <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs font-semibold text-stone-800">
          Servidor de prueba
        </span>
      ) : null}
      <span
        className="min-w-[150px] flex-1 break-words text-stone-600"
        data-testid="cloudbeds-last-sync"
      >
        {lastSync ? `Última sincronización: ${lastSync}` : "Todavía no se ha sincronizado"}
      </span>
      {canSync ? (
        <form action={action}>
          <Button type="submit" disabled={pending} variant="secondary">
            {pending ? "Sincronizando…" : "Sincronizar con Cloudbeds"}
          </Button>
        </form>
      ) : null}
      {state.tone || lastError ? (
        <p
          role={state.tone === "error" || (!state.tone && lastError) ? "alert" : "status"}
          data-testid="cloudbeds-outcome"
          className={cn(
            "w-full font-medium",
            state.tone === "success" ? "text-positive" : "text-critical",
          )}
        >
          {state.message || lastError}
        </p>
      ) : null}
    </section>
  );
}
