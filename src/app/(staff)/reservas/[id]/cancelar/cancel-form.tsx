"use client";
import { RecordOutcome } from "../../_components/record-outcome";

import Link from "next/link";
import styles from "../../_components/records.module.css";
import { useState } from "react";
import { Button, buttonClass } from "@/ui/button";
import { Field, Textarea } from "@/ui/field";
import { cancelReservationAction } from "../../_lib/actions";
import { OutcomeAlert } from "../../_lib/outcome-alert";
import { useWorkspaceForm } from "../../_lib/use-workspace-form";

export function CancelForm({
  reservationId,
  code,
  revision,
  idempotencyKey,
  available,
}: {
  reservationId: string;
  code: string;
  revision: number;
  idempotencyKey: string;
  available: boolean;
}) {
  const { state, formAction, pending, onSubmit } = useWorkspaceForm(cancelReservationAction, {
    status: "idle",
  });
  const [expectedRevision, setExpectedRevision] = useState(revision);
  const [reason, setReason] = useState(state.values?.reason ?? "");
  const [confirmed, setConfirmed] = useState(state.values?.confirm === "si");
  const errorFor = (name: string) => (state.field === name ? state.message : undefined);

  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className={`${styles.form} ${styles.surface} space-y-4`}
    >
      <input type="hidden" name="reservationId" value={reservationId} />
      <input type="hidden" name="expectedRevision" value={expectedRevision} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <RecordOutcome state={state} fieldId={state.field}>
        <OutcomeAlert
          state={state}
          reservationId={reservationId}
          expectedRevision={expectedRevision}
          onAdoptRevision={setExpectedRevision}
        />
      </RecordOutcome>
      <Field
        label="Motivo de la cancelación"
        htmlFor="reason"
        hint="Obligatorio. Queda registrado en el historial de la reserva."
        error={errorFor("reason")}
      >
        <Textarea
          id="reason"
          name="reason"
          rows={3}
          required
          minLength={3}
          maxLength={500}
          value={reason}
          aria-invalid={Boolean(errorFor("reason")) || undefined}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <div className="space-y-1">
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            id="confirm"
            name="confirm"
            value="si"
            required
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            Confirmo que deseo cancelar la reserva {code}. Entiendo que no se emite ningún reembolso
            automático.
          </span>
        </label>
        {errorFor("confirm") ? <p className="text-xs text-red-700">{errorFor("confirm")}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || !available} variant="danger">
          {pending ? "Cancelando…" : "Cancelar reserva"}
        </Button>
        <Link href={`/reservas/${reservationId}`} className={buttonClass("ghost")}>
          Volver sin cancelar
        </Link>
        {!available ? (
          <span className="text-xs text-stone-600">
            La cancelación aún no está disponible en esta instalación.
          </span>
        ) : null}
      </div>
    </form>
  );
}
