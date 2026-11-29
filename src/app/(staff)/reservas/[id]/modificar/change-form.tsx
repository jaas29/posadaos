"use client";
import { RecordOutcome } from "../../_components/record-outcome";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { ReservationDetail } from "@/contracts/reservations";
import type { RoomTypeWithRooms } from "@/modules/property";
import type { RatePlanOption } from "../../_lib/rate-acceptance-fields";
import styles from "../../_components/records.module.css";
import { formatLocalDate } from "@/contracts/dates";
import { useHydrated } from "@/ui/use-hydrated";
import { Button, buttonClass } from "@/ui/button";
import { Field, Textarea } from "@/ui/field";
import { changeReservationAction } from "../../_lib/actions";
import { OutcomeAlert } from "../../_lib/outcome-alert";
import { StayItemsEditor } from "../../_lib/stay-items-editor";
import {
  describeChanges,
  draftFromItem,
  draftsFromValues,
  type StayItemDraft,
} from "../../_lib/stay-items";
import { useWorkspaceForm } from "../../_lib/use-workspace-form";

export function ChangeForm({
  reservation,
  roomTypes,
  idempotencyKey,
  available,
  ratePlans,
}: {
  reservation: ReservationDetail;
  roomTypes: RoomTypeWithRooms[];
  idempotencyKey: string;
  available: boolean;
  ratePlans: RatePlanOption[];
}) {
  const { state, formAction, pending, onSubmit } = useWorkspaceForm(changeReservationAction, {
    status: "idle",
  });
  const ready = useHydrated();
  const v = state.values;
  const [items, setItems] = useState<StayItemDraft[]>(() => {
    const restored = draftsFromValues(v);
    return restored.length ? restored : reservation.items.map(draftFromItem);
  });
  const [notes, setNotes] = useState(v?.notes ?? reservation.notes ?? "");
  const [reason, setReason] = useState(v?.reason ?? "");
  const [confirmRemoval, setConfirmRemoval] = useState(v?.confirmRemoval === "si");
  const [expectedRevision, setExpectedRevision] = useState(reservation.revision);

  const typeName = (id: string) => roomTypes.find((t) => t.id === id)?.name ?? "Tipo desconocido";
  const summary = useMemo(
    () =>
      describeChanges(reservation.items, items, typeName, {
        before: reservation.notes ?? "",
        after: notes,
      }),
    // typeName only depends on roomTypes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reservation, items, notes, roomTypes],
  );
  const errorFor = (name: string) =>
    state.field === name && state.itemIndex === undefined ? state.message : undefined;

  return (
    <form action={formAction} onSubmit={onSubmit} className={`${styles.form} space-y-6`}>
      <input type="hidden" name="reservationId" value={reservation.id} />
      <input type="hidden" name="expectedRevision" value={expectedRevision} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="removedCount" value={summary.removed} />
      <RecordOutcome
        state={state}
        fieldId={
          state.field
            ? state.itemIndex !== undefined
              ? `item-${state.itemIndex}-${["acceptedTotalMinor", "acceptedRatePlanRevision", "acceptedPriceAcknowledged"].includes(state.field) ? "ratePlanId" : state.field}`
              : state.field
            : undefined
        }
      >
        <OutcomeAlert
          state={state}
          typeName={typeName}
          reservationId={reservation.id}
          expectedRevision={expectedRevision}
          onAdoptRevision={setExpectedRevision}
        />
      </RecordOutcome>

      <div className={styles.formGrid}>
        <div className="min-w-0 space-y-6">
          <section aria-labelledby="items-heading" className="space-y-3">
            <h2 id="items-heading" className="text-sm font-semibold">
              Habitaciones de la reserva
            </h2>
            <StayItemsEditor
              disabled={!ready}
              items={items}
              onChange={setItems}
              roomTypes={roomTypes}
              ratePlans={ratePlans}
              allowRoomSelection={(item) => !item.id}
              errorItem={state.itemIndex}
              errorField={state.itemIndex !== undefined ? state.field : undefined}
              errorMessage={state.message}
              removalNote="Quitarla la retira de la reserva; su historial se conserva."
            />
          </section>

          <fieldset
            disabled={!ready}
            className="space-y-4 rounded-lg border border-stone-200 bg-white p-5"
          >
            <legend className="px-1 text-sm font-semibold">Notas y motivo</legend>
            <p className="text-xs text-stone-500">
              Los datos del huésped se editan en su ficha. Si cambia fechas o huéspedes de una
              estadía con precio aceptado, debe volver a cotizarla y aceptar el nuevo total.
            </p>
            <Field label="Notas" htmlFor="notes">
              <Textarea
                id="notes"
                name="notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </Field>
            <Field
              label="Motivo del cambio"
              htmlFor="reason"
              hint="Obligatorio. Queda registrado en el historial."
              error={errorFor("reason")}
            >
              <Textarea
                id="reason"
                name="reason"
                rows={2}
                required
                minLength={3}
                maxLength={500}
                value={reason}
                aria-invalid={Boolean(errorFor("reason")) || undefined}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
          </fieldset>
        </div>
        <aside className={styles.summary}>
          <h2>Estadía original</h2>
          <ul>
            {reservation.items.map((item) => (
              <li key={item.id}>
                <strong>{item.roomTypeName}</strong>
                <p className="text-sm">
                  {formatLocalDate(item.arrival)} → {formatLocalDate(item.departure)}
                </p>
                <p className="text-sm text-stone-600">
                  {item.adults} adulto(s) · {item.children} niño(s)
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-sm text-stone-600">
            Las asignaciones se conservan al editar solo notas. Revise los avisos de reasignación si
            cambia fechas o tipo.
          </p>
        </aside>
      </div>
      <section
        aria-labelledby="summary-heading"
        className={`${styles.review} text-sm`}
        data-testid="change-summary"
      >
        <h2 id="summary-heading" className="font-semibold">
          Resumen de cambios antes de guardar
        </h2>
        {summary.changed ? (
          <ul className="mt-2 list-disc pl-5">
            {summary.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-stone-600">Todavía no hay cambios.</p>
        )}
        {summary.removed > 0 ? (
          <div className="mt-3">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                id="confirmRemoval"
                name="confirmRemoval"
                value="si"
                required
                disabled={!ready}
                checked={confirmRemoval}
                onChange={(e) => setConfirmRemoval(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Confirmo que deseo quitar {summary.removed}{" "}
                {summary.removed === 1 ? "habitación" : "habitaciones"} de la reserva.
              </span>
            </label>
            {errorFor("confirmRemoval") ? (
              <p className="text-xs text-red-700">{errorFor("confirmRemoval")}</p>
            ) : null}
          </div>
        ) : null}
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!ready || pending || !available || !summary.changed}>
          {pending ? "Guardando…" : "Guardar cambios"}
        </Button>
        <Link href={`/reservas/${reservation.id}`} className={buttonClass("ghost")}>
          Volver sin guardar
        </Link>
        <p className="text-xs text-stone-500">
          La disponibilidad y la revisión se verifican nuevamente al guardar.
        </p>
      </div>
    </form>
  );
}
