import "server-only";
import { STATUS_LABELS, type ReservationStatus } from "@/contracts/reservations";
import { createImportService, IMPORT_PERMISSION } from "@/modules/migration";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

/** Import service for the signed-in staff member (user-scoped client; SQL rechecks access). */
export async function requireImportStaff() {
  const context = await requireStaff();
  const client = await createUserClient();
  return {
    ...context,
    allowed: context.actor.permissions.has(IMPORT_PERMISSION),
    imports: createImportService(client, context.actor),
  };
}

export const OUTCOME_LABELS: Record<string, string> = {
  new: "Nueva",
  created: "Creada",
  already_imported: "Ya importada",
  update: "Se actualizará",
  updated: "Actualizada",
  changed_since_import: "Cambió desde la importación",
  duplicate_in_file: "Duplicada en el archivo",
  quarantined: "En cuarentena",
};

export const OUTCOME_TONES: Record<string, string> = {
  new: "border-brand-100 bg-brand-50 text-brand-900",
  created: "border-brand-100 bg-brand-50 text-brand-900",
  already_imported: "border-stone-300 bg-stone-100 text-stone-700",
  update: "border-sky-200 bg-sky-50 text-sky-900",
  updated: "border-sky-200 bg-sky-50 text-sky-900",
  changed_since_import: "border-amber-300 bg-amber-50 text-amber-900",
  duplicate_in_file: "border-stone-300 bg-stone-100 text-stone-700",
  quarantined: "border-red-200 bg-red-50 text-red-900",
};

export const FINANCIAL_LABELS: Record<string, string> = {
  ready: "Se registrará como evidencia (sin movimientos)",
  recorded: "Evidencia registrada (sin movimientos)",
  already_recorded: "Evidencia ya registrada",
  pending_currency: "Pendiente: confirme la moneda",
  none: "Sin montos",
  skipped: "No aplica",
  changed_after_reconciliation: "Monto cambió tras conciliación: revisar",
};

const CHANGE_LABELS: Record<string, string> = {
  status: "Estado",
  arrival: "Llegada",
  departure: "Salida",
  rooms: "Habitaciones",
  adults: "Adultos",
  children: "Niños",
  guest_name: "Nombre",
  email: "Correo",
  phone: "Teléfono",
  amounts: "Montos de origen",
  source: "Origen (no interpretado)",
};

function changeValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (field === "status" && typeof value === "string" && value in STATUS_LABELS) {
    return STATUS_LABELS[value as ReservationStatus];
  }
  if ((field === "arrival" || field === "departure") && typeof value === "string") {
    return value.split("-").reverse().join("/");
  }
  if (field === "source" && typeof value === "object") {
    const v = value as Record<string, string | null>;
    return `categoría «${v.category ?? "—"}», habitación «${v.rooms ?? "—"}»`;
  }
  if (field === "amounts" && typeof value === "object") {
    const v = value as Record<string, string | null>;
    return `total ${v.total_minor ?? "—"} · pagado ${v.paid_minor ?? "—"} · saldo ${v.reported_balance_minor ?? "—"} (unidades menores${v.currency ? ` ${v.currency}` : ""})`;
  }
  return String(value);
}

/** One recorded import change as Spanish before -> after text. */
export function describeChange(change: { field: string; before: unknown; after: unknown }) {
  return {
    label: CHANGE_LABELS[change.field] ?? change.field,
    before: changeValue(change.field, change.before),
    after: changeValue(change.field, change.after),
  };
}

/** Parses `cat:<category key>` entries (GET query or form data) into the owner's mapping. */
export function categoryMapFrom(entries: Iterable<[string, unknown]>): Record<string, string> {
  const map: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (name.startsWith("cat:") && typeof value === "string") map[name.slice(4)] = value;
  }
  return map;
}
