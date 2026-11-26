import type { PostgrestError } from "@supabase/supabase-js";
import type { FailedResult } from "@/contracts/result";
import { mapReservationError } from "./errors";

const VALIDATION: Record<string, string> = {
  already_checked_in: "La reserva ya tiene la entrada registrada; no se aplicó de nuevo.",
  already_checked_out: "La reserva ya tiene la salida registrada; no se aplicó de nuevo.",
  transition_invalid: "El estado actual de la reserva no permite esta operación.",
  check_in_too_early: "La llegada de esta reserva todavía no es hoy en la zona horaria del hotel.",
  check_in_after_departure: "La fecha de salida ya pasó; no se puede registrar la entrada.",
  assignment_incomplete:
    "Todas las habitaciones deben estar asignadas para todas las noches antes de registrar la entrada.",
  early_departure_unsupported:
    "La salida es antes de la fecha prevista. La salida anticipada aún no está disponible: requiere modificar primero la fecha de salida.",
  decision_reason_required: "Indique el motivo de la decisión.",
  settlement_decision_invalid:
    "El saldo está conciliado en cero: no corresponde registrar una decisión de saldo.",
  primary_guest_required: "El huésped principal no se puede quitar de la reserva desde aquí.",
  search_invalid: "Escriba al menos 2 caracteres para buscar.",
  reason_invalid: "Indique un motivo de entre 1 y 1000 caracteres.",
};

/** Maps guest/stay function errors; everything else follows the reservation mapping. */
export function mapGuestStayError(
  error: Pick<PostgrestError, "code" | "message" | "details" | "hint">,
): FailedResult {
  if (error.code === "PT404" && error.message === "guest_not_found") {
    return { status: "not_found", code: "guest_not_found", message: "El huésped no existe." };
  }
  if (error.code === "PT403" && error.message === "settlement_override_denied") {
    return {
      status: "denied",
      code: "permission_denied",
      message:
        "Su usuario no tiene permiso para autorizar una salida sin saldo confirmado. Solicite la decisión a un propietario/a.",
    };
  }
  if (error.code === "PT422" && error.details && error.details in VALIDATION) {
    return { status: "validation", code: error.details, message: VALIDATION[error.details]! };
  }
  return mapReservationError(error);
}

export function parseDetails(value: string | null | undefined): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
