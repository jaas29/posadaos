"use client";
import { RecordOutcome } from "../_components/record-outcome";

import { useState } from "react";
import { SOURCE_LABELS, RESERVATION_SOURCES } from "@/contracts/reservations";
import type { RoomTypeWithRooms } from "@/modules/property";
import type { RatePlanOption } from "../_lib/rate-acceptance-fields";
import { useHydrated } from "@/ui/use-hydrated";
import { FormActions } from "@/ui/workspace";
import styles from "../_components/records.module.css";
import { Field, Input, Select, Textarea } from "@/ui/field";
import { createReservationAction } from "../_lib/actions";
import { OutcomeAlert } from "../_lib/outcome-alert";
import { StayItemsEditor } from "../_lib/stay-items-editor";
import { draftsFromValues, emptyDraft, type StayItemDraft } from "../_lib/stay-items";
import { useWorkspaceForm } from "../_lib/use-workspace-form";

export function ReservationForm({
  roomTypes,
  ratePlans,
  idempotencyKey,
  defaultArrival,
  defaultDeparture,
  prefill,
}: {
  roomTypes: RoomTypeWithRooms[];
  ratePlans: RatePlanOption[];
  idempotencyKey: string;
  defaultArrival: string;
  defaultDeparture: string;
  prefill?: Partial<StayItemDraft>;
}) {
  const { state, formAction, pending, onSubmit } = useWorkspaceForm(createReservationAction, {
    status: "idle",
  });
  const ready = useHydrated();
  const v = state.values;
  const [items, setItems] = useState<StayItemDraft[]>(() => {
    const restored = draftsFromValues(v);
    return restored.length
      ? restored
      : [
          emptyDraft({
            roomTypeId: roomTypes[0]?.id ?? "",
            arrival: defaultArrival,
            departure: defaultDeparture,
            ...prefill,
          }),
        ];
  });
  const errorFor = (name: string) =>
    state.field === name && state.itemIndex === undefined ? state.message : undefined;
  const typeName = (id: string) => roomTypes.find((t) => t.id === id)?.name ?? "Tipo desconocido";

  return (
    <form
      data-workspace-ready={ready}
      action={formAction}
      onSubmit={onSubmit}
      className={`${styles.form} space-y-6`}
      aria-describedby="form-status"
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <RecordOutcome
        state={state}
        fieldId={
          state.field
            ? state.itemIndex !== undefined
              ? `item-${state.itemIndex}-${["acceptedTotalMinor", "acceptedRatePlanRevision", "acceptedPriceAcknowledged"].includes(state.field) ? "ratePlanId" : state.field}`
              : state.field
            : undefined
        }
        id="form-status"
      >
        <OutcomeAlert state={state} typeName={typeName} />
      </RecordOutcome>

      <div className={styles.formGrid}>
        <div className="min-w-0 space-y-6">
          <section aria-labelledby="stay-heading" className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="stay-heading" className="text-sm font-semibold">
                1 · Estadía · {items.length} {items.length === 1 ? "habitación" : "habitaciones"}
              </h2>
              <p className="text-xs text-stone-500">
                Cada habitación es un elemento separado de la misma reserva.
              </p>
            </div>
            <StayItemsEditor
              disabled={!ready}
              items={items}
              onChange={setItems}
              roomTypes={roomTypes}
              ratePlans={ratePlans}
              allowRoomSelection={() => true}
              errorItem={state.itemIndex}
              errorField={state.itemIndex !== undefined ? state.field : undefined}
              errorMessage={state.message}
            />
          </section>

          <fieldset
            disabled={!ready}
            className="grid grid-cols-1 gap-4 rounded-lg border border-stone-200 bg-white p-5 lg:grid-cols-3"
          >
            <legend className="px-1 text-sm font-semibold">2 · Huésped principal</legend>
            <Field label="Nombre completo" htmlFor="fullName" error={errorFor("fullName")}>
              <Input
                id="fullName"
                name="fullName"
                required
                autoComplete="off"
                defaultValue={v?.fullName}
              />
            </Field>
            <Field label="Correo electrónico" htmlFor="email" error={errorFor("email")}>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="off"
                defaultValue={v?.email}
              />
            </Field>
            <Field label="Teléfono" htmlFor="phone" error={errorFor("phone")}>
              <Input
                id="phone"
                name="phone"
                type="tel"
                autoComplete="off"
                defaultValue={v?.phone}
              />
            </Field>
            <Field label="Origen" htmlFor="source">
              <Select id="source" name="source" defaultValue={v?.source ?? "direct"}>
                {RESERVATION_SOURCES.filter(
                  (s) => !["booking_com", "expedia", "import", "direct_web"].includes(s),
                ).map((source) => (
                  <option key={source} value={source}>
                    {SOURCE_LABELS[source]}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="lg:col-span-3">
              <Field label="Notas" htmlFor="notes" error={errorFor("notes")}>
                <Textarea id="notes" name="notes" rows={3} defaultValue={v?.notes} />
              </Field>
            </div>
          </fieldset>
        </div>
        <aside className={styles.summary} aria-label="Revisión de la reserva">
          <h2>3 · Precio y revisión</h2>
          <ul>
            {items.map((item, index) => (
              <li key={index}>
                <strong>
                  Habitación {index + 1} · {typeName(item.roomTypeId)}
                </strong>
                <p className="mt-1 text-sm">
                  {item.arrival || "Llegada pendiente"} → {item.departure || "Salida pendiente"}
                </p>
                <p className="text-sm text-stone-600">
                  {item.adults} adulto(s) · {item.children || "0"} niño(s)
                </p>
                <p className="mt-1 text-xs text-stone-600">
                  {item.acceptedTotalMinor
                    ? "Revise el total y su aceptación en la habitación."
                    : "Sin precio aceptado."}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-sm text-stone-600">
            Revisar esta información no crea una reserva. La disponibilidad se valida al guardar.
          </p>
        </aside>
      </div>
      <FormActions
        pending={pending}
        disabled={!ready}
        submitLabel="Crear reserva"
        cancel={{ href: "/reservas", label: "Volver sin guardar" }}
      >
        <p className="text-xs text-stone-500">
          La disponibilidad y cualquier precio aceptado se verifican nuevamente al guardar.
          {ratePlans.length === 0
            ? " No hay planes persistentes disponibles para cotizar esta reserva."
            : " Elija un plan, revise el total y confirme su aceptación antes de guardar."}
        </p>
      </FormActions>
    </form>
  );
}
