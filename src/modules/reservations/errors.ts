import type { PostgrestError } from "@supabase/supabase-js";
import type { ConflictCode, FailedResult } from "@/contracts/result";

const VALIDATION_MESSAGES: Record<string, string> = {
  reason_invalid: "Indique un motivo de entre 1 y 1000 caracteres.",
  mutation_invalid: "Revise los datos del cambio y la revisión de la reserva.",
  transition_invalid: "El estado actual de la reserva no permite esta operación.",
  hold_expired: "La retención venció. Consulte la disponibilidad y cree una nueva reserva.",
  hold_expiry_invalid: "El vencimiento debe ser futuro y dentro de las próximas 24 horas.",
  stay_item_invalid: "La estadía no pertenece a esta reserva o ya fue retirada.",
  segments_invalid:
    "Los segmentos deben cubrir toda la estadía en orden, sin huecos ni superposiciones.",
  block_invalid: "Revise la habitación y el período del bloqueo (máximo 366 noches).",
  block_released: "Este bloqueo ya fue liberado.",
  limit_invalid: "El límite debe estar entre 1 y 100.",
  search_invalid: "Revise el texto, las fechas y el límite de búsqueda.",
  idempotency_key_invalid: "La solicitud no tiene un identificador válido. Recargue el formulario.",
  guest_required: "Ingrese los datos del huésped.",
  guest_name_required: "Ingrese el nombre del huésped.",
  guest_email_invalid: "El correo electrónico del huésped no es válido.",
  guest_phone_invalid: "El teléfono del huésped es demasiado largo.",
  notes_too_long: "Las notas no pueden superar 4000 caracteres.",
  price_unavailable:
    "La tarifa ya no está disponible o tiene una regla pendiente. Cotice de nuevo antes de guardar.",
  price_currency_mismatch:
    "La moneda de la tarifa no coincide con la moneda de la reserva. Revise el plan seleccionado.",
  price_acceptance_invalid:
    "Falta aceptar la cotización completa. Vuelva a cotizar esta habitación.",
  price_acceptance_required:
    "Esta estadía ya tiene un precio aceptado. Vuelva a cotizar y acepte el nuevo total antes de cambiar fechas o huéspedes.",
  items_required: "Agregue entre una y diez habitaciones.",
  item_malformed: "Los datos de la habitación no son válidos.",
  dates_required: "Indique las fechas de llegada y salida.",
  departure_not_after_arrival: "La salida debe ser posterior a la llegada.",
  stay_too_long: "La estadía no puede superar 90 noches.",
  arrival_in_past: "La llegada no puede ser anterior a hoy en la zona horaria del hotel.",
  room_type_invalid: "El tipo de habitación no existe o no está activo en este hotel.",
  occupants_invalid: "Indique al menos un adulto y un número válido de niños.",
  occupancy_exceeded: "La cantidad de huéspedes supera la ocupación máxima del tipo de habitación.",
  room_invalid: "La habitación seleccionada no pertenece a ese tipo o no está activa.",
};

/** Reservation-owned conflicts; finance state conflicts are mapped by the finance module. */
type ReservationConflictCode = Exclude<
  ConflictCode,
  | "import_summary_already_reconciled"
  | "import_summary_superseded"
  | "multiple_import_summaries_need_batch_reconciliation"
  | "folio_has_existing_entries"
>;

const CONFLICT_MESSAGES: Record<ReservationConflictCode, string> = {
  inventory_unavailable:
    "No hay disponibilidad para el tipo de habitación en una o más noches seleccionadas.",
  room_unavailable: "La habitación seleccionada ya está ocupada en esas fechas.",
  idempotency_key_reused:
    "Esta solicitud ya se usó con datos diferentes. Recargue el formulario para crear otra reserva.",
  price_changed:
    "La tarifa cambió después de cotizar. Revise y acepte el precio actualizado antes de guardar.",
  stale_revision: "La reserva cambió mientras la editaba. Revise los datos actuales.",
};

export interface InventoryShortage {
  room_type_id: string;
  night: string;
  available: number;
  requested: number;
}

function parseJson(value: string | null): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Maps a database/PostgREST error from reservation functions to an explicit result. */
export function mapReservationError(
  error: Pick<PostgrestError, "code" | "message" | "details" | "hint">,
): FailedResult {
  if (error.details === "cloudbeds_authoritative")
    return {
      status: "provider_pending",
      code: "cloudbeds_authoritative",
      message:
        "Cloudbeds es la fuente de inventario. Cambie esta reserva en Cloudbeds; no se guardó ningún cambio local.",
    };
  switch (error.code) {
    case "PT401":
      return {
        status: "denied",
        code: "not_authenticated",
        message: "Su sesión no es válida o expiró. Ingrese de nuevo.",
      };
    case "PT403":
    case "42501":
      return {
        status: "denied",
        code: "permission_denied",
        message: "No tiene permiso para realizar esta acción en este hotel.",
      };
    case "PT404":
      return {
        status: "not_found",
        code: error.message,
        message:
          error.message === "reservation_not_found"
            ? "La reserva no existe."
            : error.message === "block_not_found"
              ? "El bloqueo no existe."
              : "El hotel no existe.",
      };
    case "PT409": {
      const code = (
        error.message in CONFLICT_MESSAGES ? error.message : "inventory_unavailable"
      ) as ReservationConflictCode;
      return {
        status: "conflict",
        code,
        message: CONFLICT_MESSAGES[code],
        details: parseJson(error.details),
      };
    }
    case "PT422": {
      const reason = error.details ?? "validation_failed";
      const itemIndex = error.hint !== null && error.hint !== "" ? Number(error.hint) : undefined;
      return {
        status: "validation",
        code: reason,
        message: VALIDATION_MESSAGES[reason] ?? "Los datos de la reserva no son válidos.",
        itemIndex: Number.isInteger(itemIndex) ? itemIndex : undefined,
      };
    }
    default: {
      const correlationId = crypto.randomUUID();
      console.error("[reservations] database error", { correlationId, code: error.code });
      return {
        status: "retryable_failure",
        code: "database_error",
        message: `No se pudo completar la operación por un error de la base de datos. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
        correlationId,
      };
    }
  }
}
