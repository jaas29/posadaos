"use client";

import { useId, useRef } from "react";
import Link from "next/link";
import type { Route } from "next";
import { Button } from "./button";
import { useHydrated } from "./use-hydrated";

/** Native modal provides focus trapping, Escape and an inert background. Full pages remain links. */
export function DetailPanel<T extends string>({
  title,
  href,
  children,
}: {
  title: string;
  href: Route<T>;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const ready = useHydrated();
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="rounded px-2 py-1 text-sm text-brand-700 underline focus-visible:outline-2 focus-visible:outline-offset-2"
        aria-haspopup="dialog"
        disabled={!ready}
        onClick={() => dialog.current?.showModal()}
      >
        <span className="sr-only">{title}: </span>Vista rápida
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={heading}
        onClose={() => trigger.current?.focus()}
        onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          const controls = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
            ),
          ).filter((element) => element.getClientRects().length > 0);
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
        className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-xl overflow-y-auto border-l border-stone-200 bg-white p-6 text-left whitespace-normal text-stone-900 shadow-xl backdrop:bg-stone-950/35"
      >
        <div className="flex items-start justify-between gap-4 border-b border-stone-200 pb-4">
          <h2 id={heading} className="text-lg font-semibold">
            {title}
          </h2>
          <Button type="button" variant="secondary" onClick={() => dialog.current?.close()}>
            Cerrar
          </Button>
        </div>
        <div className="space-y-4 py-5 text-sm">{children}</div>
        <p className="mb-4 text-xs text-stone-600">
          Resumen de esta página. Abra el detalle para consultar el estado actual y realizar
          acciones.
        </p>
        <Link href={href} className="font-semibold text-brand-700 underline">
          Abrir detalle completo
        </Link>
      </dialog>
    </>
  );
}
