"use client";
import { RecordOutcome } from "../../_components/record-outcome";

import Link from "next/link";
import styles from "../../_components/records.module.css";
import { useState } from "react";
import { formatLocalDate, isLocalDate, nightsBetween, type LocalDate } from "@/contracts/dates";
import type { RoomAssignmentSegment } from "@/contracts/reservations";
import { Button, buttonClass } from "@/ui/button";
import { Field, Input, Select, Textarea } from "@/ui/field";
import { assignReservationAction } from "../../_lib/actions";
import { OutcomeAlert } from "../../_lib/outcome-alert";
import {
  buildSegments,
  draftsFromSegments,
  occupancyConflicts,
  removeSegment,
  segmentDraftsFromValues,
  segmentFieldName,
  splitLastSegment,
  type RoomOccupancy,
  type SegmentDraft,
} from "../../_lib/segments";
import { useWorkspaceForm } from "../../_lib/use-workspace-form";

const SHORT = new Intl.DateTimeFormat("es-CR", { day: "numeric", month: "short", timeZone: "UTC" });

export function AssignForm({
  reservationId,
  revision,
  idempotencyKey,
  stay,
  initialSegments,
  rooms,
  occupancy,
  hintsAvailable,
  available,
}: {
  reservationId: string;
  revision: number;
  idempotencyKey: string;
  stay: { id: string; arrival: LocalDate; departure: LocalDate };
  initialSegments: RoomAssignmentSegment[];
  rooms: { id: string; code: string; name: string }[];
  occupancy: RoomOccupancy[];
  hintsAvailable: boolean;
  available: boolean;
}) {
  const { state, formAction, pending, onSubmit } = useWorkspaceForm(assignReservationAction, {
    status: "idle",
  });
  const [drafts, setDrafts] = useState<SegmentDraft[]>(() => {
    const restored = segmentDraftsFromValues(state.values);
    return restored.length ? restored : draftsFromSegments(initialSegments);
  });
  const [reason, setReason] = useState(state.values?.reason ?? "");
  const [expectedRevision, setExpectedRevision] = useState(revision);

  const built = buildSegments(stay, drafts);
  const segmentError =
    state.field === "segment" ? { index: state.itemIndex, message: state.message } : undefined;
  const totalNights = nightsBetween(stay.arrival, stay.departure);
  const update = (index: number, patch: Partial<SegmentDraft>) =>
    setDrafts(drafts.map((d, i) => (i === index ? { ...d, ...patch } : d)));

  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className={`${styles.form} ${styles.section} space-y-4`}
    >
      <input type="hidden" name="reservationId" value={reservationId} />
      <input type="hidden" name="stayItemId" value={stay.id} />
      <input type="hidden" name="stayArrival" value={stay.arrival} />
      <input type="hidden" name="stayDeparture" value={stay.departure} />
      <input type="hidden" name="expectedRevision" value={expectedRevision} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <RecordOutcome
        state={state}
        fieldId={
          state.field === "segment" && state.itemIndex !== undefined
            ? `segment-${state.itemIndex}-room`
            : state.field
        }
      >
        <OutcomeAlert
          state={state}
          reservationId={reservationId}
          expectedRevision={expectedRevision}
          onAdoptRevision={setExpectedRevision}
        />
      </RecordOutcome>

      <h2 className="text-sm font-semibold">Nueva asignación</h2>
      <p className="text-xs text-stone-500">
        Cada tramo cubre noches consecutivas. Para un cambio de habitación agregue un tramo e
        indique hasta qué fecha se queda en la primera habitación.
        {hintsAvailable
          ? ""
          : " No se pudo leer la ocupación de las habitaciones para sugerencias."}
      </p>
      <ol className="space-y-3">
        {drafts.map((draft, index) => {
          const last = index === drafts.length - 1;
          const start = index === 0 ? stay.arrival : (drafts[index - 1]!.departure as LocalDate);
          const end = last ? stay.departure : draft.departure;
          const range = isLocalDate(start) && isLocalDate(end) && start < end;
          const busy =
            range && draft.roomId ? occupancyConflicts(occupancy, draft.roomId, start, end) : [];
          const label = `Tramo ${index + 1}`;
          return (
            <li key={index}>
              <fieldset
                className="grid grid-cols-1 gap-3 rounded-md border border-stone-200 p-4 md:grid-cols-4"
                data-testid={`segment-${index}`}
              >
                <legend className="px-1 text-sm font-medium">{label}</legend>
                <div className="text-sm">
                  <span className="block text-xs text-stone-600">Desde</span>
                  <span>{isLocalDate(start) ? formatLocalDate(start) : start}</span>
                </div>
                {last ? (
                  <div className="text-sm">
                    <span className="block text-xs text-stone-600">Hasta (salida)</span>
                    <span>{formatLocalDate(stay.departure)}</span>
                    <input
                      type="hidden"
                      name={segmentFieldName(index, "departure")}
                      value={stay.departure}
                    />
                  </div>
                ) : (
                  <Field
                    label={`Hasta (${label.toLowerCase()})`}
                    htmlFor={`segment-${index}-departure`}
                  >
                    <Input
                      id={`segment-${index}-departure`}
                      name={segmentFieldName(index, "departure")}
                      type="date"
                      required
                      min={isLocalDate(start) ? start : undefined}
                      max={stay.departure}
                      value={draft.departure}
                      onChange={(e) => update(index, { departure: e.target.value })}
                    />
                  </Field>
                )}
                <Field
                  label={`Habitación (${label.toLowerCase()})`}
                  htmlFor={`segment-${index}-room`}
                >
                  <Select
                    id={`segment-${index}-room`}
                    name={segmentFieldName(index, "roomId")}
                    value={draft.roomId}
                    aria-describedby={busy.length ? `segment-${index}-busy` : undefined}
                    onChange={(e) => update(index, { roomId: e.target.value })}
                  >
                    <option value="">Sin asignar</option>
                    {rooms.map((room) => (
                      <option key={room.id} value={room.id}>
                        {room.code} · {room.name}
                        {range && occupancyConflicts(occupancy, room.id, start, end).length
                          ? " — ocupada en parte del tramo"
                          : ""}
                      </option>
                    ))}
                  </Select>
                </Field>
                <div className="flex items-end">
                  {drafts.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="text-red-700"
                      onClick={() => setDrafts(removeSegment(drafts, index))}
                    >
                      Quitar {label.toLowerCase()}
                    </Button>
                  ) : null}
                </div>
                {busy.length ? (
                  <p id={`segment-${index}-busy`} className="text-xs text-amber-800 md:col-span-4">
                    Ocupada por{" "}
                    {busy
                      .map(
                        (b) =>
                          `${b.code} ${formatLocalDate(b.arrival, SHORT)}–${formatLocalDate(b.departure, SHORT)}`,
                      )
                      .join(", ")}
                    . Al guardar se informará el conflicto.
                  </p>
                ) : null}
                {segmentError && segmentError.index === index ? (
                  <p className="text-xs text-red-700 md:col-span-4">{segmentError.message}</p>
                ) : null}
              </fieldset>
            </li>
          );
        })}
      </ol>
      <Button
        type="button"
        variant="secondary"
        disabled={totalNights < 2 || drafts.length >= totalNights}
        onClick={() => setDrafts(splitLastSegment(stay, drafts))}
      >
        Agregar cambio de habitación
      </Button>
      {!built.ok ? (
        <p className="text-sm text-red-700" role="status">
          {built.message}
        </p>
      ) : null}

      {built.ok ? (
        <section className={styles.review} aria-label="Revisión de la nueva asignación">
          <h2 className="font-semibold">Revisar antes de guardar</h2>
          <ol className="mt-2 space-y-2">
            {built.segments.map((segment, index) => (
              <li key={segment.arrival}>
                Tramo {index + 1}: {formatLocalDate(segment.arrival)} →{" "}
                {formatLocalDate(segment.departure)} ·{" "}
                {rooms.find((room) => room.id === segment.roomId)?.code ?? "Sin asignar"}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <Field
        label="Motivo de la asignación o el cambio"
        htmlFor="reason"
        hint="Obligatorio. Queda registrado en el historial."
        error={state.field === "reason" ? state.message : undefined}
      >
        <Textarea
          id="reason"
          name="reason"
          rows={2}
          required
          minLength={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || !available || !built.ok}>
          {pending ? "Guardando…" : "Guardar asignación"}
        </Button>
        <Link href={`/reservas/${reservationId}`} className={buttonClass("ghost")}>
          Volver sin guardar
        </Link>
      </div>
    </form>
  );
}
