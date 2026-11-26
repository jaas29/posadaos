// Form submission handlers for the reservation workspace. They only call the public
// ReservationService; server actions wrap them with the signed-in staff context.
import { isLocalDate } from "@/contracts/dates";
import {
  RESERVATION_SOURCES,
  type ReservationService,
  type ReservationSource,
} from "@/contracts/reservations";
import {
  failureState,
  invalidState,
  unavailableState,
  type WorkspaceFormState,
} from "./form-state";
import { buildSegments, readSegmentDrafts, segmentDraftValues } from "./segments";
import { draftsToValues, MAX_ITEMS, readItemDrafts, toItemInput } from "./stay-items";

export type SubmitOutcome =
  { kind: "redirect"; href: string } | { kind: "state"; state: WorkspaceFormState };

const text = (formData: FormData, name: string) => String(formData.get(name) ?? "");

const MIN_REASON = 3;
const MAX_REASON = 500;

function readMutation(formData: FormData) {
  return {
    reservationId: text(formData, "reservationId"),
    expectedRevision: text(formData, "expectedRevision"),
    idempotencyKey: text(formData, "idempotencyKey"),
    reason: text(formData, "reason").trim(),
  };
}

function checkMutation(
  mutation: ReturnType<typeof readMutation>,
  values: Record<string, string>,
): WorkspaceFormState | { revision: number } {
  const revision = Number(mutation.expectedRevision);
  if (!Number.isInteger(revision) || revision < 0) {
    return invalidState("Falta la revisión de la reserva. Recargue la página.", values);
  }
  if (mutation.idempotencyKey.length < 8) {
    return invalidState(
      "La solicitud no tiene un identificador válido. Recargue la página.",
      values,
    );
  }
  if (mutation.reason.length < MIN_REASON) {
    return invalidState("Indique el motivo del cambio (al menos 3 caracteres).", values, "reason");
  }
  if (mutation.reason.length > MAX_REASON) {
    return invalidState("El motivo no puede superar 500 caracteres.", values, "reason");
  }
  return { revision };
}

const isState = (value: unknown): value is WorkspaceFormState =>
  typeof value === "object" && value !== null && "status" in value;

/** After a stale revision, report which revision is current so the user can decide. */
async function withCurrentRevision(
  service: ReservationService,
  reservationId: string,
  state: WorkspaceFormState,
): Promise<WorkspaceFormState> {
  if (state.tone !== "stale") return state;
  const current = await service.getReservation(reservationId);
  return current.status === "ok" ? { ...state, currentRevision: current.data.revision } : state;
}

const resultHref = (reservationId: string, resultado: string) =>
  `/reservas/${reservationId}?resultado=${resultado}`;

export async function submitCreate(
  service: ReservationService,
  formData: FormData,
  freshKey: () => string,
): Promise<SubmitOutcome> {
  const drafts = readItemDrafts(formData);
  const values: Record<string, string> = {
    idempotencyKey: text(formData, "idempotencyKey"),
    fullName: text(formData, "fullName"),
    email: text(formData, "email"),
    phone: text(formData, "phone"),
    source: text(formData, "source"),
    notes: text(formData, "notes"),
    ...draftsToValues(drafts),
  };
  if (drafts.length > MAX_ITEMS) {
    return { kind: "state", state: invalidState("Máximo 10 habitaciones por reserva.", values) };
  }
  const source = (RESERVATION_SOURCES as readonly string[]).includes(values.source!)
    ? (values.source as ReservationSource)
    : "direct";

  const result = await service.createReservation({
    idempotencyKey: values.idempotencyKey!,
    source,
    notes: values.notes,
    guest: { fullName: values.fullName!, email: values.email, phone: values.phone },
    items: drafts.map((draft) => toItemInput(draft, { includeId: false })),
  });
  if (result.status === "ok") {
    return {
      kind: "redirect",
      href: `/reservas/${result.data.reservationId}?creada=${result.data.replayed ? "repetida" : "1"}`,
    };
  }
  return { kind: "state", state: failureState(result, values, freshKey) };
}

export async function submitChange(
  service: ReservationService,
  formData: FormData,
  freshKey: () => string,
): Promise<SubmitOutcome> {
  const mutation = readMutation(formData);
  const drafts = readItemDrafts(formData);
  const values: Record<string, string> = {
    ...mutation,
    notes: text(formData, "notes"),
    confirmRemoval: text(formData, "confirmRemoval"),
    removedCount: text(formData, "removedCount"),
    ...draftsToValues(drafts),
  };
  if (!service.changeReservation) {
    return { kind: "state", state: unavailableState("changeReservation", values) };
  }
  const checked = checkMutation(mutation, values);
  if (isState(checked)) return { kind: "state", state: checked };
  if (drafts.length === 0) {
    return {
      kind: "state",
      state: invalidState(
        "La reserva debe conservar al menos una habitación. Para anularla use «Cancelar reserva».",
        values,
      ),
    };
  }
  if (drafts.length > MAX_ITEMS) {
    return { kind: "state", state: invalidState("Máximo 10 habitaciones por reserva.", values) };
  }
  if (Number(values.removedCount) > 0 && values.confirmRemoval !== "si") {
    return {
      kind: "state",
      state: invalidState(
        "Confirme que desea quitar habitaciones de la reserva.",
        values,
        "confirmRemoval",
      ),
    };
  }

  const result = await service.changeReservation({
    reservationId: mutation.reservationId,
    expectedRevision: checked.revision,
    idempotencyKey: mutation.idempotencyKey,
    reason: mutation.reason,
    notes: values.notes,
    items: drafts.map((draft) => toItemInput(draft, { includeId: true })),
  });
  if (result.status === "ok") {
    return {
      kind: "redirect",
      href: resultHref(result.data.reservationId, result.data.replayed ? "repetida" : "modificada"),
    };
  }
  const state = failureState(result, values, freshKey);
  return {
    kind: "state",
    state: await withCurrentRevision(service, mutation.reservationId, state),
  };
}

export async function submitCancel(
  service: ReservationService,
  formData: FormData,
  freshKey: () => string,
): Promise<SubmitOutcome> {
  const mutation = readMutation(formData);
  const values: Record<string, string> = { ...mutation, confirm: text(formData, "confirm") };
  if (!service.cancelReservation) {
    return { kind: "state", state: unavailableState("cancelReservation", values) };
  }
  const checked = checkMutation(mutation, values);
  if (isState(checked)) return { kind: "state", state: checked };
  if (values.confirm !== "si") {
    return {
      kind: "state",
      state: invalidState("Marque la confirmación para cancelar la reserva.", values, "confirm"),
    };
  }

  const result = await service.cancelReservation({
    reservationId: mutation.reservationId,
    expectedRevision: checked.revision,
    idempotencyKey: mutation.idempotencyKey,
    reason: mutation.reason,
  });
  if (result.status === "ok") {
    return {
      kind: "redirect",
      href: resultHref(result.data.reservationId, result.data.replayed ? "repetida" : "cancelada"),
    };
  }
  const state = failureState(result, values, freshKey);
  return {
    kind: "state",
    state: await withCurrentRevision(service, mutation.reservationId, state),
  };
}

export async function submitAssign(
  service: ReservationService,
  formData: FormData,
  freshKey: () => string,
): Promise<SubmitOutcome> {
  const mutation = readMutation(formData);
  const drafts = readSegmentDrafts(formData);
  const stayItemId = text(formData, "stayItemId");
  const arrival = text(formData, "stayArrival");
  const departure = text(formData, "stayDeparture");
  const values: Record<string, string> = {
    ...mutation,
    stayItemId,
    stayArrival: arrival,
    stayDeparture: departure,
    ...segmentDraftValues(drafts),
  };
  if (!service.assignReservation) {
    return { kind: "state", state: unavailableState("assignReservation", values) };
  }
  const checked = checkMutation(mutation, values);
  if (isState(checked)) return { kind: "state", state: checked };
  if (!isLocalDate(arrival) || !isLocalDate(departure) || !stayItemId) {
    return {
      kind: "state",
      state: invalidState("Faltan los datos de la estadía. Recargue la página.", values),
    };
  }
  const built = buildSegments({ arrival, departure }, drafts);
  if (!built.ok) {
    return { kind: "state", state: invalidState(built.message, values, "segment", built.index) };
  }

  const result = await service.assignReservation({
    reservationId: mutation.reservationId,
    expectedRevision: checked.revision,
    idempotencyKey: mutation.idempotencyKey,
    reason: mutation.reason,
    stayItemId,
    segments: built.segments,
  });
  if (result.status === "ok") {
    return {
      kind: "redirect",
      href: resultHref(result.data.reservationId, result.data.replayed ? "repetida" : "asignada"),
    };
  }
  const state = failureState(result, values, freshKey);
  return {
    kind: "state",
    state: await withCurrentRevision(service, mutation.reservationId, state),
  };
}
