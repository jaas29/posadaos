import type { PostgrestError } from "@supabase/supabase-js";
import type { FailedResult } from "@/contracts/result";
import { mapReservationError } from "@/modules/reservations";

const VALIDATION: Record<string, string> = {
  operation_invalid: "La operación no es válida. Revise los datos o recargue la página.",
  idempotency_key_invalid: "La solicitud no tiene un identificador válido. Recargue la página.",
  reason_invalid: "El motivo no puede superar 1000 caracteres.",
  reason_required: "Indique el motivo.",
  item_inactive: "Ese servicio está desactivado en el catálogo.",
  reservation_inactive:
    "La reserva está cancelada, es no-show o ya salió; no admite nuevas experiencias.",
  schedule_invalid: "Indique la fecha y la hora del servicio.",
  service_date_past: "La fecha del servicio ya pasó.",
  service_date_outside_stay:
    "La fecha del servicio debe estar entre la llegada y la salida de la estadía.",
  pax_invalid: "Indique entre 1 y 50 personas.",
  guest_invalid: "El huésped no pertenece a esta reserva.",
  pickup_too_long: "El lugar o las indicaciones de recogida son demasiado largos.",
  flight_invalid: "El número de vuelo no puede superar 20 caracteres.",
  notes_too_long: "Las notas son demasiado largas.",
  transition_invalid: "El estado actual de la solicitud no permite esta acción.",
  supplier_reference_required: "Indique la referencia de confirmación del proveedor.",
  supplier_reference_invalid: "La referencia del proveedor no puede superar 200 caracteres.",
  charge_entry_invalid:
    "El movimiento financiero no corresponde a esta experiencia. No se vinculó el cargo.",
  charge_requires_confirmation:
    "Solo una experiencia confirmada por el proveedor se carga al folio.",
  reversal_entry_invalid: "La reversión no corresponde al cargo de esta experiencia.",
  supplier_name_invalid: "Indique el nombre del proveedor (máximo 200 caracteres).",
  supplier_name_taken: "Ya existe un proveedor con ese nombre.",
  supplier_email_invalid: "Ingrese un correo válido para el proveedor.",
  supplier_phone_invalid: "El teléfono no puede superar 40 caracteres.",
  supplier_invalid: "Seleccione un proveedor activo de este hotel.",
  item_name_invalid: "Indique el nombre del servicio (máximo 200 caracteres).",
  item_name_taken: "Ya existe un servicio con ese nombre.",
  kind_invalid: "Seleccione tour o transporte.",
  pricing_unit_invalid: "Indique si el precio es por persona o por servicio.",
  charge_policy_invalid: "Seleccione cuándo se carga al folio.",
  price_invalid: "Ingrese un precio mayor que cero.",
  cost_invalid: "Ingrese un costo de proveedor válido.",
  currency_not_configured:
    "Esa moneda no está habilitada para este hotel. Un propietario/a debe configurarla primero.",
  capacity_invalid: "La capacidad debe estar entre 1 y 500.",
  duration_invalid: "La duración debe estar entre 1 y 1440 minutos.",
  description_too_long: "La descripción es demasiado larga.",
};

const NOT_FOUND: Record<string, string> = {
  booking_not_found: "La solicitud de experiencia no existe en este hotel.",
  item_not_found: "El servicio no existe en el catálogo de este hotel.",
  reservation_not_found: "La reserva no existe.",
};

/** Maps experiences RPC errors to explicit Spanish outcomes. */
export function mapExperienceError(
  error: Pick<PostgrestError, "code" | "message" | "details" | "hint">,
): FailedResult {
  if (error.code === "PT404" && error.message in NOT_FOUND) {
    return { status: "not_found", code: error.message, message: NOT_FOUND[error.message]! };
  }
  if (error.code === "PT409" && error.message === "experience_capacity_exceeded") {
    let detail: { capacity?: number; used?: number } = {};
    try {
      detail = JSON.parse(error.details ?? "{}");
    } catch {
      // keep the generic message
    }
    const left =
      detail.capacity !== undefined && detail.used !== undefined
        ? ` Quedan ${Math.max(detail.capacity - detail.used, 0)} cupos de ${detail.capacity}.`
        : "";
    return {
      status: "validation",
      code: "experience_capacity_exceeded",
      message: `No hay cupo suficiente para esa salida.${left} Este cupo es el límite del hotel, no la disponibilidad del proveedor.`,
      field: "pax",
    };
  }
  if (error.code === "PT409" && error.message === "stale_revision") {
    return {
      status: "conflict",
      code: "stale_revision",
      message: "La solicitud cambió mientras la editaba. Revise el estado actual.",
    };
  }
  if (error.code === "PT409" && error.message === "idempotency_key_reused") {
    return {
      status: "conflict",
      code: "idempotency_key_reused",
      message: "Esta solicitud ya se usó con datos diferentes. Recargue la página.",
    };
  }
  if (
    error.code === "PT409" &&
    (error.message === "experience_already_charged" ||
      error.message === "experience_already_reversed")
  ) {
    return {
      status: "validation",
      code: error.message,
      message:
        error.message === "experience_already_charged"
          ? "Esta experiencia ya tiene un cargo en el folio; no se duplicó."
          : "El cargo de esta experiencia ya fue revertido.",
    };
  }
  if (error.code === "PT422" && error.details && error.details in VALIDATION) {
    return { status: "validation", code: error.details, message: VALIDATION[error.details]! };
  }
  if (error.code === "42501" && error.message === "experience_history_immutable") {
    return {
      status: "denied",
      code: "permission_denied",
      message: "El historial de una experiencia no se edita ni se borra.",
    };
  }
  return mapReservationError(error);
}
