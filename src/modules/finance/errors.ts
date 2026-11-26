import type { PostgrestError } from "@supabase/supabase-js";
import type { ConflictCode, FailedResult } from "@/contracts/result";
import { mapReservationError } from "@/modules/reservations";

const VALIDATION: Record<string, string> = {
  action_invalid: "La operación financiera no es válida. Recargue la página.",
  key_invalid: "La solicitud no tiene un identificador válido. Recargue la página.",
  payload_invalid: "Los datos del movimiento no son válidos. Revise el formulario.",
  currency_not_configured:
    "Esa moneda no está habilitada para este hotel. Un propietario/a debe configurarla primero.",
  currency_mismatch: "La moneda del movimiento no coincide con la moneda del folio.",
  evidence_invalid: "Indique fuente, referencia y estado de origen del resumen importado.",
  evidence_already_recorded: "Ese resumen importado ya estaba registrado; no se duplicó.",
  amount_invalid: "Ingrese un monto entero en unidades menores, sin decimales ni separadores.",
  amount_out_of_range: "El monto supera el límite permitido para un movimiento.",
  amount_sign_invalid:
    "El monto no corresponde al tipo de movimiento (cargos, impuestos y reembolsos suman; pagos restan).",
  reason_invalid: "Indique un motivo de entre 1 y 1000 caracteres.",
  kind_invalid: "Seleccione un tipo de movimiento válido.",
  entry_invalid:
    "Revise la descripción (máximo 300 caracteres), la referencia y la fecha del movimiento.",
  payment_method_invalid: "Seleccione el medio de pago: efectivo, transferencia o externo.",
  reversal_of_reversal: "Una reversión no se puede revertir. Registre un ajuste si hace falta.",
  entry_already_reversed: "Este movimiento ya fue revertido; no se puede revertir dos veces.",
  reconciliation_input_invalid:
    "Para conciliar indique moneda, saldo inicial exacto, motivo y la confirmación explícita.",
  reported_balance_missing:
    "El resumen importado no trae un saldo reportado. Queda pendiente de revisión; no se calcula total menos pagado.",
  source_currency_mismatch: "La moneda confirmada no coincide con la moneda del resumen importado.",
  reported_balance_mismatch:
    "El saldo inicial ingresado no coincide exactamente con el saldo reportado por la fuente.",
};

/** Finance state conflicts (members of the shared ConflictCode union). */
type FinanceStateConflict = Extract<
  ConflictCode,
  | "import_summary_already_reconciled"
  | "import_summary_superseded"
  | "multiple_import_summaries_need_batch_reconciliation"
  | "folio_has_existing_entries"
>;

const STATE_CONFLICTS: Record<FinanceStateConflict, string> = {
  import_summary_already_reconciled: "Este resumen importado ya fue conciliado.",
  import_summary_superseded:
    "Este resumen importado fue reemplazado por una versión más reciente de Cloudbeds. Concilie la versión actual.",
  multiple_import_summaries_need_batch_reconciliation:
    "Hay más de un resumen importado para esta reserva y moneda. Requiere revisión de la importación (conciliación por lote).",
  folio_has_existing_entries:
    "El folio de esa moneda ya tiene movimientos. No se puede registrar un saldo inicial importado sobre él.",
};

const NOT_FOUND: Record<string, string> = {
  folio_not_found: "El folio no existe en este hotel.",
  entry_not_found: "El movimiento no existe en este folio.",
  reservation_not_found: "La reserva no existe.",
  import_summary_not_found: "El resumen importado no existe.",
};

/** Maps finance RPC errors to explicit Spanish outcomes; never reports success or zero. */
export function mapFinanceError(
  error: Pick<PostgrestError, "code" | "message" | "details" | "hint">,
): FailedResult {
  if (error.code === "PT404" && error.message in NOT_FOUND) {
    return { status: "not_found", code: error.message, message: NOT_FOUND[error.message]! };
  }
  if (error.code === "PT409" && error.message === "idempotency_key_reused") {
    return {
      status: "conflict",
      code: "idempotency_key_reused",
      message: "Esta solicitud ya se usó con datos diferentes. Recargue la página.",
    };
  }
  if (error.code === "PT409" && error.message in STATE_CONFLICTS) {
    const code = error.message as FinanceStateConflict;
    return { status: "conflict", code, message: STATE_CONFLICTS[code] };
  }
  if (error.code === "PT422" && error.details && error.details in VALIDATION) {
    return { status: "validation", code: error.details, message: VALIDATION[error.details]! };
  }
  if (error.code === "42501" && error.message === "financial_history_immutable") {
    return {
      status: "denied",
      code: "permission_denied",
      message:
        "Los movimientos financieros no se editan ni se borran. Corrija con una reversión o un ajuste.",
    };
  }
  if (error.code === "PT500") {
    const correlationId = crypto.randomUUID();
    return {
      status: "retryable_failure",
      code: error.message || "finance_failed",
      message: `No se pudo completar la operación financiera. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
      correlationId,
    };
  }
  return mapReservationError(error);
}
