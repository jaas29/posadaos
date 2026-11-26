"use client";

import { useEffect, useId, useRef, useState } from "react";
import { FormActions } from "@/ui/workspace";
import styles from "../experiences.module.css";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Field, Input, Select, Textarea } from "@/ui/field";
import { useWorkspaceForm } from "../../reservas/_lib/use-workspace-form";
import {
  cancelAction,
  changeAction,
  confirmAction,
  createSupplierAction,
  declineAction,
  postChargeAction,
  requestAction,
  reverseChargeAction,
  saveItemAction,
} from "./actions";
import type { ExpFormState } from "./form-state";

type Action = (prev: ExpFormState, formData: FormData) => Promise<ExpFormState>;

function useExpForm(action: Action) {
  // The shared hook is typed for the reservation form state; the shapes are compatible.
  return useWorkspaceForm(action as never, { status: "idle" }) as unknown as {
    state: ExpFormState;
    formAction: (formData: FormData) => void;
    pending: boolean;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
}

const errorFor = (state: ExpFormState, name: string) =>
  state.field === name ? state.message : undefined;

export function ExpAlert({ state }: { state: ExpFormState }) {
  const ref = useRef<HTMLDivElement>(null);
  const generatedId = useId();
  const [fieldId, setFieldId] = useState<string | null>(null);
  useEffect(() => {
    if (state.status !== "error") return;
    const field = state.field
      ? ref.current?.closest("form")?.elements.namedItem(state.field)
      : null;
    if (field instanceof HTMLElement) {
      if (!field.id) field.id = `${generatedId}-field`;
      setFieldId(field.id);
    } else setFieldId(null);
    ref.current?.focus();
  }, [state, generatedId]);
  if (state.status !== "error") return null;
  return (
    <div ref={ref} tabIndex={-1} data-testid="exp-outcome" data-code={state.code ?? ""}>
      <Alert tone="error" title={state.title}>
        <p>{state.message}</p>
        {fieldId ? (
          <a className="mt-2 inline-block text-sm underline" href={`#${fieldId}`}>
            Revisar campo
          </a>
        ) : null}
      </Alert>
    </div>
  );
}

export interface ItemOption {
  id: string;
  label: string;
  kind: "tour" | "transport";
  defaultPickup: string | null;
  priceLabel?: string;
  costLabel?: string;
  capacity?: number;
  supplierName?: string;
}

export interface BookingDefaults {
  bookingId?: string;
  revision?: number;
  itemId?: string;
  guestId?: string | null;
  serviceDate?: string;
  startTime?: string;
  pax?: number;
  pickupLocation?: string | null;
  pickupTime?: string | null;
  flightNumber?: string | null;
  notes?: string | null;
}

export function BookingForm({
  idempotencyKey,
  reservationId,
  items,
  guests,
  minDate,
  maxDate,
  defaults,
}: {
  idempotencyKey: string;
  reservationId?: string;
  items?: ItemOption[];
  guests: { id: string; name: string }[];
  minDate: string;
  maxDate: string;
  defaults?: BookingDefaults;
}) {
  const isChange = Boolean(defaults?.bookingId);
  const { state, formAction, pending, onSubmit } = useExpForm(
    isChange ? changeAction : requestAction,
  );
  const v = state.values;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = items?.find((item) => item.id === (selectedId ?? v?.itemId ?? defaults?.itemId));
  const val = (name: keyof BookingDefaults & string, fallback?: string | number | null) =>
    v?.[name] ?? (fallback === null || fallback === undefined ? "" : String(fallback));
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className={`${styles.form} space-y-4`}
      aria-label={isChange ? "Modificar solicitud de experiencia" : "Solicitar experiencia"}
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      {reservationId ? <input type="hidden" name="reservationId" value={reservationId} /> : null}
      {isChange ? (
        <>
          <input type="hidden" name="bookingId" value={defaults!.bookingId} />
          <input type="hidden" name="expectedRevision" value={defaults!.revision} />
        </>
      ) : null}
      <ExpAlert state={state} />
      <fieldset className="grid grid-cols-1 gap-4 rounded-lg border border-stone-200 bg-white p-5 lg:grid-cols-3">
        <legend className="px-1 text-sm font-semibold">Servicio</legend>
        {items ? (
          <div className="lg:col-span-2">
            <Field label="Tour o traslado" htmlFor="itemId" error={errorFor(state, "itemId")}>
              <Select
                id="itemId"
                name="itemId"
                required
                onChange={(event) => setSelectedId(event.target.value)}
                defaultValue={val("itemId", defaults?.itemId)}
              >
                <option value="">Seleccione…</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ) : null}
        <Field label="Huésped" htmlFor="guestId" error={errorFor(state, "guestId")}>
          <Select id="guestId" name="guestId" defaultValue={val("guestId", defaults?.guestId)}>
            <option value="">Toda la reserva</option>
            {guests.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Fecha del servicio"
          htmlFor="serviceDate"
          hint="Dentro de la estadía (llegada a salida)."
          error={errorFor(state, "serviceDate")}
        >
          <Input
            id="serviceDate"
            name="serviceDate"
            type="date"
            required
            min={minDate}
            max={maxDate}
            defaultValue={val("serviceDate", defaults?.serviceDate)}
          />
        </Field>
        <Field label="Hora de inicio" htmlFor="startTime" error={errorFor(state, "startTime")}>
          <Input
            id="startTime"
            name="startTime"
            type="time"
            required
            defaultValue={val("startTime", defaults?.startTime)}
          />
        </Field>
        <Field label="Personas" htmlFor="pax" error={errorFor(state, "pax")}>
          <Input
            id="pax"
            name="pax"
            type="number"
            min={1}
            max={50}
            required
            defaultValue={val("pax", defaults?.pax ?? 2)}
          />
        </Field>
      </fieldset>
      <fieldset className="grid grid-cols-1 gap-4 rounded-lg border border-stone-200 bg-white p-5 lg:grid-cols-3">
        <legend className="px-1 text-sm font-semibold">Recogida y vuelo</legend>
        <Field
          label="Lugar de recogida"
          htmlFor="pickupLocation"
          hint="Vacío = punto del catálogo, si existe; en otro caso queda por confirmar."
          error={errorFor(state, "pickupLocation")}
        >
          <Input
            id="pickupLocation"
            name="pickupLocation"
            maxLength={300}
            defaultValue={val("pickupLocation", defaults?.pickupLocation)}
          />
        </Field>
        <Field label="Hora de recogida" htmlFor="pickupTime" error={errorFor(state, "pickupTime")}>
          <Input
            id="pickupTime"
            name="pickupTime"
            type="time"
            defaultValue={val("pickupTime", defaults?.pickupTime)}
          />
        </Field>
        <Field
          label="Número de vuelo"
          htmlFor="flightNumber"
          hint="Para traslados de aeropuerto."
          error={errorFor(state, "flightNumber")}
        >
          <Input
            id="flightNumber"
            name="flightNumber"
            maxLength={20}
            defaultValue={val("flightNumber", defaults?.flightNumber)}
          />
        </Field>
        <div className="lg:col-span-3">
          <Field label="Notas" htmlFor="notes" error={errorFor(state, "notes")}>
            <Textarea
              id="notes"
              name="notes"
              rows={2}
              maxLength={2000}
              defaultValue={val("notes", defaults?.notes)}
            />
          </Field>
        </div>
      </fieldset>
      {selected ? (
        <section className="border-y border-stone-200 py-5" aria-label="Revisión del servicio">
          <h2 className="font-semibold">Antes de solicitar</h2>
          <dl className={`${styles.facts} text-sm`}>
            <div>
              <dt>Proveedor</dt>
              <dd>{selected.supplierName ?? "Sin información"}</dd>
            </div>
            <div>
              <dt>Venta</dt>
              <dd>{selected.priceLabel ?? "Precio por consultar"}</dd>
            </div>
            <div>
              <dt>Costo proveedor</dt>
              <dd>{selected.costLabel ?? "Costo no confirmado · comisión desconocida"}</dd>
            </div>
            <div>
              <dt>Recogida del catálogo</dt>
              <dd>{selected.defaultPickup ?? "Por confirmar"} · hora por confirmar</dd>
            </div>
            <div>
              <dt>Límite del hotel</dt>
              <dd>
                {selected.capacity ?? "Desconocido"} personas por salida; disponibilidad del
                proveedor sin confirmar.
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-sm text-stone-600">
            El importe total se calcula al guardar según las personas y la unidad de precio. Cada
            importe conserva la moneda indicada.
          </p>
        </section>
      ) : null}
      <p className="text-sm text-stone-600">
        La solicitud queda pendiente hasta que el proveedor confirme. Registrarla no reserva cupo
        con el proveedor ni genera cargos.
      </p>
      <FormActions
        pending={pending}
        submitLabel={isChange ? "Guardar cambios" : "Registrar solicitud"}
        cancel={{ href: "/experiencias", label: "Volver a experiencias" }}
      />
    </form>
  );
}

function ActionShell({
  action,
  testId,
  children,
}: {
  action: Action;
  testId: string;
  children: (state: ExpFormState, pending: boolean) => React.ReactNode;
}) {
  const { state, formAction, pending, onSubmit } = useExpForm(action);
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      data-testid={testId}
      className={`${styles.form} border-b border-stone-200 py-5 space-y-3`}
    >
      {children(state, pending)}
      <ExpAlert state={state} />
    </form>
  );
}

export function ConfirmForm({
  bookingId,
  revision,
  idempotencyKey,
}: {
  bookingId: string;
  revision: number;
  idempotencyKey: string;
}) {
  return (
    <ActionShell action={confirmAction} testId="confirm-form">
      {(state, pending) => (
        <div className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="bookingId" value={bookingId} />
          <input type="hidden" name="expectedRevision" value={revision} />
          <input
            type="hidden"
            name="idempotencyKey"
            value={state.idempotencyKey ?? idempotencyKey}
          />
          <label className="text-xs">
            <span className="block text-stone-600">Referencia del proveedor</span>
            <Input
              name="supplierReference"
              required
              maxLength={200}
              className="w-56"
              aria-label="Referencia del proveedor"
              defaultValue={state.values?.supplierReference}
            />
          </label>
          <Button type="submit" disabled={pending}>
            Marcar confirmado por proveedor
          </Button>
        </div>
      )}
    </ActionShell>
  );
}

export function CloseForm({
  kind,
  bookingId,
  revision,
  idempotencyKey,
  note,
}: {
  kind: "decline" | "cancel";
  bookingId: string;
  revision: number;
  idempotencyKey: string;
  note?: string;
}) {
  const label = kind === "decline" ? "Marcar rechazado por proveedor" : "Cancelar experiencia";
  return (
    <ActionShell action={kind === "decline" ? declineAction : cancelAction} testId={`${kind}-form`}>
      {(state, pending) => (
        <div className="space-y-1">
          <div className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="bookingId" value={bookingId} />
            <input type="hidden" name="expectedRevision" value={revision} />
            <input
              type="hidden"
              name="idempotencyKey"
              value={state.idempotencyKey ?? idempotencyKey}
            />
            <label className="text-xs">
              <span className="block text-stone-600">Motivo</span>
              <Input
                name="reason"
                required
                maxLength={1000}
                className="w-72"
                aria-label={`Motivo: ${label}`}
                defaultValue={state.values?.reason}
              />
            </label>
            <Button type="submit" variant="secondary" disabled={pending}>
              {label}
            </Button>
          </div>
          {note ? <p className="text-xs text-stone-500">{note}</p> : null}
        </div>
      )}
    </ActionShell>
  );
}

export function PostChargeForm({ bookingId }: { bookingId: string }) {
  return (
    <ActionShell action={postChargeAction} testId="post-charge-form">
      {(_state, pending) => (
        <>
          <input type="hidden" name="bookingId" value={bookingId} />
          <Button type="submit" disabled={pending}>
            Registrar cargo en folio
          </Button>
        </>
      )}
    </ActionShell>
  );
}

export function ReverseChargeForm({
  bookingId,
  idempotencyKey,
}: {
  bookingId: string;
  idempotencyKey: string;
}) {
  return (
    <ActionShell action={reverseChargeAction} testId="reverse-charge-form">
      {(state, pending) => (
        <div className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="bookingId" value={bookingId} />
          <input
            type="hidden"
            name="idempotencyKey"
            value={state.idempotencyKey ?? idempotencyKey}
          />
          <label className="text-xs">
            <span className="block text-stone-600">Motivo de la reversión</span>
            <Input
              name="reason"
              required
              maxLength={1000}
              className="w-72"
              aria-label="Motivo de la reversión"
              defaultValue={state.values?.reason}
            />
          </label>
          <Button type="submit" variant="secondary" disabled={pending}>
            Revertir cargo en folio
          </Button>
        </div>
      )}
    </ActionShell>
  );
}

export function SupplierForm({ idempotencyKey }: { idempotencyKey: string }) {
  const { state, formAction, pending, onSubmit } = useExpForm(createSupplierAction);
  const v = state.values;
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className={`${styles.form} space-y-4`}
      aria-label="Nuevo proveedor"
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <ExpAlert state={state} />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Field label="Nombre del proveedor" htmlFor="supplier-name" error={errorFor(state, "name")}>
          <Input id="supplier-name" name="name" required maxLength={200} defaultValue={v?.name} />
        </Field>
        <Field label="Teléfono" htmlFor="supplier-phone" error={errorFor(state, "phone")}>
          <Input id="supplier-phone" name="phone" maxLength={40} defaultValue={v?.phone} />
        </Field>
        <Field label="Correo" htmlFor="supplier-email" error={errorFor(state, "email")}>
          <Input id="supplier-email" name="email" type="email" defaultValue={v?.email} />
        </Field>
      </div>
      <Button type="submit" variant="secondary" disabled={pending}>
        Agregar proveedor
      </Button>
    </form>
  );
}

export interface ItemFormDefaults {
  itemId: string;
  revision: number;
  supplierId: string;
  kind: string;
  name: string;
  description: string | null;
  price: string;
  currency: string;
  pricingUnit: string;
  supplierCost: string;
  capacity: number;
  durationMinutes: number | null;
  defaultPickup: string | null;
  pickupNotes: string | null;
  chargePolicy: string;
  active: boolean;
}

export function ItemForm({
  idempotencyKey,
  suppliers,
  currencies,
  defaults,
}: {
  idempotencyKey: string;
  suppliers: { id: string; name: string }[];
  currencies: string[];
  defaults?: ItemFormDefaults;
}) {
  const { state, formAction, pending, onSubmit } = useExpForm(saveItemAction);
  const v = state.values;
  const p = defaults?.itemId ? `item-${defaults.itemId.slice(0, 8)}-` : "item-new-";
  const val = (name: string, fallback?: string | number | null) =>
    v?.[name] ?? (fallback === null || fallback === undefined ? "" : String(fallback));
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className={`${styles.form} space-y-4`}
      aria-label={defaults ? `Editar ${defaults.name}` : "Nuevo servicio"}
    >
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      {defaults ? (
        <>
          <input type="hidden" name="itemId" value={defaults.itemId} />
          <input type="hidden" name="expectedRevision" value={defaults.revision} />
        </>
      ) : null}
      <ExpAlert state={state} />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-4">
        <Field label="Nombre" htmlFor={`${p}name`} error={errorFor(state, "name")}>
          <Input
            id={`${p}name`}
            name="name"
            required
            maxLength={200}
            defaultValue={val("name", defaults?.name)}
          />
        </Field>
        <Field label="Tipo" htmlFor={`${p}kind`} error={errorFor(state, "kind")}>
          <Select id={`${p}kind`} name="kind" defaultValue={val("kind", defaults?.kind ?? "tour")}>
            <option value="tour">Tour</option>
            <option value="transport">Transporte</option>
          </Select>
        </Field>
        <Field label="Proveedor" htmlFor={`${p}supplier`} error={errorFor(state, "supplierId")}>
          <Select
            id={`${p}supplier`}
            name="supplierId"
            required
            defaultValue={val("supplierId", defaults?.supplierId)}
          >
            <option value="">Seleccione…</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Moneda" htmlFor={`${p}currency`} error={errorFor(state, "currency")}>
          <Select
            id={`${p}currency`}
            name="currency"
            defaultValue={val("currency", defaults?.currency ?? currencies[0])}
          >
            {currencies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Precio de venta" htmlFor={`${p}price`} error={errorFor(state, "price")}>
          <Input
            id={`${p}price`}
            name="price"
            required
            inputMode="decimal"
            defaultValue={val("price", defaults?.price)}
          />
        </Field>
        <Field label="Unidad de precio" htmlFor={`${p}unit`} error={errorFor(state, "pricingUnit")}>
          <Select
            id={`${p}unit`}
            name="pricingUnit"
            defaultValue={val("pricingUnit", defaults?.pricingUnit ?? "per_person")}
          >
            <option value="per_person">Por persona</option>
            <option value="per_booking">Por servicio</option>
          </Select>
        </Field>
        <Field
          label="Costo del proveedor"
          htmlFor={`${p}cost`}
          hint="En la misma moneda y unidad que la venta. Vacío = costo y comisión desconocidos."
          error={errorFor(state, "supplierCost")}
        >
          <Input
            id={`${p}cost`}
            name="supplierCost"
            inputMode="decimal"
            defaultValue={val("supplierCost", defaults?.supplierCost)}
          />
        </Field>
        <Field label="Cupo por salida" htmlFor={`${p}capacity`} error={errorFor(state, "capacity")}>
          <Input
            id={`${p}capacity`}
            name="capacity"
            type="number"
            min={1}
            max={500}
            required
            defaultValue={val("capacity", defaults?.capacity ?? 10)}
          />
        </Field>
        <Field
          label="Duración (min)"
          htmlFor={`${p}duration`}
          error={errorFor(state, "durationMinutes")}
        >
          <Input
            id={`${p}duration`}
            name="durationMinutes"
            type="number"
            min={1}
            max={1440}
            defaultValue={val("durationMinutes", defaults?.durationMinutes)}
          />
        </Field>
        <Field
          label="Punto de recogida"
          htmlFor={`${p}pickup`}
          error={errorFor(state, "defaultPickup")}
        >
          <Input
            id={`${p}pickup`}
            name="defaultPickup"
            maxLength={300}
            defaultValue={val("defaultPickup", defaults?.defaultPickup)}
          />
        </Field>
        <Field
          label="Indicaciones de recogida"
          htmlFor={`${p}notes`}
          error={errorFor(state, "pickupNotes")}
        >
          <Input
            id={`${p}notes`}
            name="pickupNotes"
            maxLength={1000}
            defaultValue={val("pickupNotes", defaults?.pickupNotes)}
          />
        </Field>
        <Field
          label="Cargo al folio"
          htmlFor={`${p}policy`}
          error={errorFor(state, "chargePolicy")}
        >
          <Select
            id={`${p}policy`}
            name="chargePolicy"
            defaultValue={val("chargePolicy", defaults?.chargePolicy ?? "on_confirmation")}
          >
            <option value="on_confirmation">Al confirmar el proveedor</option>
            <option value="manual">Solo por acción del personal</option>
          </Select>
        </Field>
        <div className="lg:col-span-3">
          <Field
            label="Descripción"
            htmlFor={`${p}description`}
            error={errorFor(state, "description")}
          >
            <Input
              id={`${p}description`}
              name="description"
              maxLength={2000}
              defaultValue={val("description", defaults?.description)}
            />
          </Field>
        </div>
        {defaults ? (
          <label className="flex items-center gap-2 self-end text-sm">
            <input type="checkbox" name="active" defaultChecked={defaults.active} /> Activo
          </label>
        ) : null}
      </div>
      <Button type="submit" variant={defaults ? "secondary" : "primary"} disabled={pending}>
        {defaults ? "Guardar servicio" : "Agregar servicio"}
      </Button>
    </form>
  );
}

export function PrintButton() {
  return (
    <Button
      type="button"
      variant="secondary"
      onClick={() => window.print()}
      className="print:hidden"
    >
      Imprimir itinerario
    </Button>
  );
}
