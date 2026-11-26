// Shared outcome shape for the reservation workspace forms. Every failed submission
// returns the user's values so nothing typed is lost, plus the key for the next attempt.
import type { ReservationWorkspaceOperations } from "@/contracts/reservations";
import type { OperationResult } from "@/contracts/result";

export type FormTone =
  "conflict" | "stale" | "validation" | "denied" | "not_found" | "unavailable" | "failure";

export const TONE_TITLES: Record<FormTone, string> = {
  conflict: "Sin disponibilidad",
  stale: "La reserva cambió mientras la editaba",
  validation: "Revise los datos",
  denied: "Acción no permitida",
  not_found: "Reserva no encontrada",
  unavailable: "Operación no disponible todavía",
  failure: "No se pudo guardar",
};

export interface WorkspaceFormState {
  status: "idle" | "error";
  tone?: FormTone;
  code?: string;
  message?: string;
  /** Last path segment of the invalid field, e.g. "departure". */
  field?: string;
  /** Stay item (0-based, form order) the error refers to. */
  itemIndex?: number;
  /** Raw conflict details from the module (e.g. inventory shortages per night). */
  details?: unknown;
  /** Revision currently stored, reported after a stale-revision conflict. */
  currentRevision?: number;
  /** Idempotency key the next submission must carry. */
  idempotencyKey?: string;
  /** Submitted form values, returned so the form never loses the user's input. */
  values?: Record<string, string>;
}

export type Capability = keyof ReservationWorkspaceOperations;

export const CAPABILITY_LABELS: Record<Capability, string> = {
  changeReservation: "Modificar reservas",
  cancelReservation: "Cancelar reservas",
  assignReservation: "Asignar y mover habitaciones",
  searchReservations: "Buscar reservas",
};

export function unavailableMessage(capability: Capability): string {
  return `${CAPABILITY_LABELS[capability]} aún no está disponible en esta instalación: el módulo de reservas todavía no ofrece esta operación. No se guardó ningún cambio.`;
}

export function missingCapabilities(service: Partial<ReservationWorkspaceOperations>) {
  return (Object.keys(CAPABILITY_LABELS) as Capability[]).filter(
    (name) => typeof service[name] !== "function",
  );
}

export function unavailableState(
  capability: Capability,
  values: Record<string, string>,
): WorkspaceFormState {
  return {
    status: "error",
    tone: "unavailable",
    code: "capability_unavailable",
    message: unavailableMessage(capability),
    idempotencyKey: values.idempotencyKey,
    values,
  };
}

/**
 * Converts a failed module result into form state. The idempotency key is kept only for
 * retryable failures, where the first attempt may have committed and a repeat must
 * resolve once; rejected attempts committed nothing, so the next submission is new.
 */
export function failureState(
  result: Exclude<OperationResult<unknown>, { status: "ok" }>,
  values: Record<string, string>,
  freshKey: () => string,
): WorkspaceFormState {
  const tone: FormTone =
    result.status === "conflict"
      ? result.code === "stale_revision"
        ? "stale"
        : "conflict"
      : result.status === "validation"
        ? "validation"
        : result.status === "denied"
          ? "denied"
          : result.status === "not_found"
            ? "not_found"
            : "failure";
  const idempotencyKey = result.status === "retryable_failure" ? values.idempotencyKey : freshKey();

  let field: string | undefined;
  let itemIndex: number | undefined;
  if (result.status === "validation") {
    const path = result.field?.split(".") ?? [];
    field = path.length ? path[path.length - 1] : undefined;
    const pathIndex = path[0] === "items" ? Number(path[1]) : NaN;
    itemIndex = Number.isInteger(pathIndex) ? pathIndex : result.itemIndex;
  }

  return {
    status: "error",
    tone,
    code: result.code,
    message: result.message,
    field,
    itemIndex,
    details: result.status === "conflict" ? result.details : undefined,
    idempotencyKey,
    values: { ...values, idempotencyKey: idempotencyKey ?? "" },
  };
}

/** Local validation error raised before calling the module. */
export function invalidState(
  message: string,
  values: Record<string, string>,
  field?: string,
  itemIndex?: number,
): WorkspaceFormState {
  return {
    status: "error",
    tone: "validation",
    code: "invalid_input",
    message,
    field,
    itemIndex,
    idempotencyKey: values.idempotencyKey,
    values,
  };
}

/** Inventory shortage rows reported by the module on `inventory_unavailable`. */
export interface ShortageDetail {
  roomTypeId: string;
  night: string;
  available: number;
  requested: number;
}

export function shortageDetails(details: unknown): ShortageDetail[] {
  if (!Array.isArray(details)) return [];
  return details.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const r = row as Record<string, unknown>;
    if (typeof r.night !== "string") return [];
    return [
      {
        roomTypeId: typeof r.room_type_id === "string" ? r.room_type_id : "",
        night: r.night,
        available: Number(r.available ?? 0),
        requested: Number(r.requested ?? 0),
      },
    ];
  });
}
