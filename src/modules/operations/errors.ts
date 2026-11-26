import type { PostgrestError } from "@supabase/supabase-js";
import type { FailedResult } from "@/contracts/result";
import { mapReservationError } from "@/modules/reservations";

const VALIDATION: Record<string, string> = {
  operation_invalid: "La operación no es válida. Recargue la página.",
  idempotency_key_invalid: "La solicitud no tiene un identificador válido. Recargue la página.",
  reason_invalid: "El motivo no puede superar 1000 caracteres.",
  reason_required: "Indique el motivo.",
  kind_invalid: "Seleccione limpieza o mantenimiento.",
  title_invalid: "Describa la tarea (máximo 200 caracteres).",
  details_too_long: "El detalle no puede superar 4000 caracteres.",
  room_invalid: "La habitación no pertenece a este hotel.",
  room_required: "Una tarea de limpieza necesita una habitación.",
  assignee_invalid: "La persona asignada no tiene acceso a operaciones en este hotel.",
  transition_invalid: "El estado actual de la tarea no permite esta acción.",
  readiness_invalid: "Indique si la habitación queda lista o pendiente.",
  task_invalid: "La tarea no corresponde a esa habitación.",
  night_invalid: "Indique una fecha válida.",
  block_invalid:
    "Revise la habitación y las fechas: el bloqueo debe empezar hoy o después y durar como máximo 366 noches.",
  block_released: "Este bloqueo ya fue liberado.",
};

/** Maps operations/readiness/block errors; everything else follows the reservation mapping. */
export function mapOperationsError(
  error: Pick<PostgrestError, "code" | "message" | "details" | "hint">,
): FailedResult {
  if (error.code === "PT404" && error.message === "task_not_found") {
    return { status: "not_found", code: "task_not_found", message: "La tarea no existe." };
  }
  if (error.code === "PT409" && error.message === "stale_revision") {
    return {
      status: "conflict",
      code: "stale_revision",
      message: "La tarea cambió mientras la editaba. Revise el estado actual.",
    };
  }
  if (error.code === "PT409" && error.message === "idempotency_key_reused") {
    return {
      status: "conflict",
      code: "idempotency_key_reused",
      message: "Esta solicitud ya se usó con datos diferentes. Recargue la página.",
    };
  }
  if (error.code === "PT422" && error.details && error.details in VALIDATION) {
    return { status: "validation", code: error.details, message: VALIDATION[error.details]! };
  }
  return mapReservationError(error);
}
