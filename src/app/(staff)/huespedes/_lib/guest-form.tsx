"use client";
import { RecordOutcome } from "../../reservas/_components/record-outcome";

import Link from "next/link";
import styles from "../../reservas/_components/records.module.css";
import { useState } from "react";
import { useHydrated } from "@/ui/use-hydrated";
import { Button, buttonClass } from "@/ui/button";
import { Field, Input, Textarea } from "@/ui/field";
import { OutcomeAlert } from "../../reservas/_lib/outcome-alert";
import { useWorkspaceForm } from "../../reservas/_lib/use-workspace-form";
import { createGuestAction, updateGuestAction } from "./actions";

export interface GuestFormValues {
  fullName: string;
  email: string;
  phone: string;
  notes: string;
}

/** Create or edit a guest. Edits carry the revision and a reason; nothing is merged. */
export function GuestForm({
  mode,
  idempotencyKey,
  initial,
  guestId,
  revision,
  returnTo,
  cancelHref,
}: {
  mode: "create" | "edit";
  idempotencyKey: string;
  initial: GuestFormValues;
  guestId?: string;
  revision?: number;
  returnTo?: string;
  cancelHref: string;
}) {
  const { state, formAction, pending, onSubmit } = useWorkspaceForm(
    mode === "create" ? createGuestAction : updateGuestAction,
    { status: "idle" },
  );
  const [expectedRevision, setExpectedRevision] = useState(revision ?? 1);
  const ready = useHydrated();
  const v = state.values;
  const [review, setReview] = useState(initial);
  const labels: Record<keyof GuestFormValues, string> = {
    fullName: "Nombre completo",
    email: "Correo electrónico",
    phone: "Teléfono",
    notes: "Notas del huésped",
  };
  const changed = (Object.keys(initial) as (keyof GuestFormValues)[]).filter(
    (key) => review[key] !== initial[key],
  );
  const errorFor = (name: string) => (state.field === name ? state.message : undefined);

  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className={`${styles.form} max-w-2xl space-y-6`}
      onChange={(event) => {
        const values = new FormData(event.currentTarget);
        setReview({
          fullName: String(values.get("fullName") ?? ""),
          email: String(values.get("email") ?? ""),
          phone: String(values.get("phone") ?? ""),
          notes: String(values.get("notes") ?? ""),
        });
      }}
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      {guestId ? <input type="hidden" name="guestId" value={guestId} /> : null}
      {mode === "edit" ? (
        <input type="hidden" name="expectedRevision" value={expectedRevision} />
      ) : null}
      {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
      <RecordOutcome state={state} fieldId={state.field}>
        <OutcomeAlert
          state={state}
          expectedRevision={expectedRevision}
          onAdoptRevision={setExpectedRevision}
        />
      </RecordOutcome>
      <fieldset disabled={!ready} className="grid grid-cols-1 gap-4">
        <legend className="px-1 text-sm font-semibold">Datos del huésped</legend>
        <Field label="Nombre completo" htmlFor="fullName" error={errorFor("fullName")}>
          <Input
            id="fullName"
            name="fullName"
            required
            autoComplete="off"
            defaultValue={v?.fullName ?? initial.fullName}
          />
        </Field>
        <Field label="Correo electrónico" htmlFor="email" error={errorFor("email")}>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="off"
            defaultValue={v?.email ?? initial.email}
          />
        </Field>
        <Field label="Teléfono" htmlFor="phone" error={errorFor("phone")}>
          <Input
            id="phone"
            name="phone"
            type="tel"
            autoComplete="off"
            defaultValue={v?.phone ?? initial.phone}
          />
        </Field>
        <details open={mode === "edit" || Boolean(initial.notes) || state.field === "notes"}>
          <summary className="mb-4 cursor-pointer text-sm font-medium">
            Notas internas (opcional)
          </summary>
          <Field
            label="Notas del huésped"
            htmlFor="notes"
            hint="Texto interno. Se muestra tal cual; nunca se interpreta como instrucciones."
            error={errorFor("notes")}
          >
            <Textarea id="notes" name="notes" rows={3} defaultValue={v?.notes ?? initial.notes} />
          </Field>
        </details>
        {mode === "edit" ? (
          <div className="min-w-0">
            <Field
              label="Motivo del cambio"
              htmlFor="reason"
              hint="Obligatorio. El valor anterior queda en el historial de auditoría."
              error={errorFor("reason")}
            >
              <Input id="reason" name="reason" required maxLength={1000} defaultValue={v?.reason} />
            </Field>
          </div>
        ) : null}
      </fieldset>
      <p className="text-xs text-stone-500">
        {mode === "create"
          ? "Se crea siempre una persona nueva: no se combina con otros huéspedes aunque compartan nombre o correo."
          : "Editar el huésped no cambia el origen ni el historial de sus reservas ni de sus folios."}
      </p>
      {mode === "edit" ? (
        <section className={styles.review} aria-label="Revisión de los datos del huésped">
          <h2 className="font-semibold">Revisar cambios</h2>
          {changed.length ? (
            <ul className="mt-3 space-y-2">
              {changed.map((key) => (
                <li key={key}>
                  <strong>{labels[key]}:</strong> {initial[key] || "Sin datos"} →{" "}
                  {review[key] || "Sin datos"}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-stone-600">Todavía no hay cambios.</p>
          )}
        </section>
      ) : null}
      <div className="ui-form-actions">
        <Button type="submit" disabled={!ready || pending}>
          {pending ? "Guardando…" : mode === "create" ? "Crear huésped" : "Guardar cambios"}
        </Button>
        <Link href={cancelHref as never} className={buttonClass("ghost")}>
          Volver sin guardar
        </Link>
      </div>
    </form>
  );
}
