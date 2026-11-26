// Staff-facing OTA channel status (user-scoped Supabase client; RLS limits every read to the
// actor's property and integrations.manage). Operator actions call the audited SQL functions
// of P13/P14, which recheck permission and property.
import type { Actor } from "@/contracts/access";
import type { OperationResult } from "@/contracts/result";
import { authorize } from "@/modules/access";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { ATTENTION_STATES } from "../types";
import { readOtaRuntime, type OtaRuntime } from "./runtime";
import type { OtaProvider } from "./types";

export const ACCESS_STATE_LABELS: Record<string, string> = {
  unknown: "Desconocido",
  application_prepared: "Solicitud preparada (no enviada)",
  submitted_by_owner: "Solicitud enviada por el propietario",
  provider_review: "En revisión del proveedor",
  test_access: "Acceso de prueba",
  live_approved: "Aprobado para producción",
  denied: "Denegado",
};
export const ACCESS_STATES = Object.keys(ACCESS_STATE_LABELS);

/** Below test access the requirement stays needs-access, whatever the code can do. */
export function needsAccess(accessState: string): boolean {
  return !["test_access", "live_approved"].includes(accessState);
}

export const JOB_STATE_LABELS: Record<string, string> = {
  pending: "En cola",
  leased: "En proceso",
  succeeded: "Completado",
  needs_reconciliation: "Requiere conciliación",
  failed: "Falló",
  exhausted: "Reintentos agotados",
  superseded: "Reemplazado por una revisión más reciente",
  parked: "En pausa",
};

export const JOB_KIND_LABELS: Record<string, string> = {
  "inventory.publish": "Disponibilidad",
  "rates.publish": "Tarifas",
  "restrictions.publish": "Restricciones",
  "message.send": "Mensaje al huésped",
  "reservation.confirm": "Confirmación de reserva",
  "ota.reservation.notify": "Reserva recibida",
  "ota.message.received": "Mensaje recibido",
};

export const CONFLICT_KIND_LABELS: Record<string, string> = {
  overbooking:
    "Sobreventa: el canal confirmó una reserva sin disponibilidad en PosadaOS. No se creó ni se modificó nada.",
  unmapped_product: "Habitación o tarifa del canal sin mapeo en PosadaOS.",
  invalid_reservation: "Datos de reserva del canal no válidos.",
  modified_after_cancel: "El canal modificó una reserva que PosadaOS ya tiene cancelada.",
  stay_in_progress: "El canal cambió o canceló una estadía en curso o terminada.",
  unknown_cancellation: "El canal canceló una reserva que PosadaOS no conoce.",
};

export interface OtaJobRow {
  id: string;
  kind: string;
  state: string;
  park_reason: string | null;
  attempts: number;
  max_attempts: number;
  last_error_code: string | null;
  last_error_message: string | null;
  updated_at: string;
}

export interface OtaConflictRow {
  id: string;
  kind: string;
  external_reservation_id: string;
  external_version: number;
  occurrences: number;
  event: Record<string, unknown>;
  detail: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface OtaStatus {
  provider: OtaProvider;
  runtime: OtaRuntime;
  account: { id: string; account_ref: string; enabled: boolean } | null;
  settings: {
    access_state: string;
    ari_window_days: number;
    last_ari_plan_at: string | null;
    last_pull_at: string | null;
    last_pull_ok_at: string | null;
    last_pull_code: string | null;
  } | null;
  counts: Record<string, number>;
  lastPublishedAt: string | null;
  attention: OtaJobRow[];
  conflicts: OtaConflictRow[];
  mappings: {
    id: string;
    room_type_id: string;
    rate_plan_id: string;
    external_room_id: string;
    external_rate_id: string;
  }[];
  roomTypes: { id: string; name: string }[];
  ratePlans: { id: string; name: string; currency: string }[];
  recent: {
    external_reservation_id: string;
    external_status: string;
    reservation_id: string;
    updated_at: string;
  }[];
}

const DENIED = {
  status: "denied",
  code: "permission_denied",
  message: "Solo un propietario/a con permiso de integraciones puede ver y gestionar los canales.",
} as const;

export async function loadOtaStatus(
  client: AppSupabaseClient,
  actor: Actor,
  provider: OtaProvider,
): Promise<OperationResult<OtaStatus>> {
  if (!authorize(actor, "integrations.manage")) return DENIED;
  const pid = actor.property.id;
  const [account, settings, all, attention, published, conflicts, mappings, types, plans, recent] =
    await Promise.all([
      client
        .from("channel_accounts")
        .select("id, account_ref, enabled")
        .eq("property_id", pid)
        .eq("channel", provider)
        .eq("provider", provider)
        .order("enabled", { ascending: false })
        .limit(1)
        .maybeSingle(),
      client
        .from("ota_channel_settings")
        .select(
          "access_state, ari_window_days, last_ari_plan_at, last_pull_at, last_pull_ok_at, last_pull_code",
        )
        .eq("property_id", pid)
        .eq("provider", provider)
        .maybeSingle(),
      client
        .from("channel_jobs")
        .select("state")
        .eq("property_id", pid)
        .eq("provider", provider)
        .limit(5000),
      client
        .from("channel_jobs")
        .select(
          "id, kind, state, park_reason, attempts, max_attempts, last_error_code, last_error_message, updated_at",
        )
        .eq("property_id", pid)
        .eq("provider", provider)
        .in("state", [...ATTENTION_STATES])
        .order("updated_at", { ascending: false })
        .limit(50),
      client
        .from("channel_jobs")
        .select("completed_at")
        .eq("property_id", pid)
        .eq("provider", provider)
        .eq("state", "succeeded")
        .in("kind", ["inventory.publish", "rates.publish", "restrictions.publish"])
        .order("completed_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      client
        .from("ota_reservation_conflicts")
        .select(
          "id, kind, external_reservation_id, external_version, occurrences, event, detail, created_at, updated_at",
        )
        .eq("property_id", pid)
        .eq("provider", provider)
        .eq("status", "open")
        .order("updated_at", { ascending: false })
        .limit(50),
      client
        .from("ota_product_mappings")
        .select("id, room_type_id, rate_plan_id, external_room_id, external_rate_id")
        .eq("property_id", pid)
        .eq("provider", provider)
        .order("created_at"),
      client
        .from("room_types")
        .select("id, name")
        .eq("property_id", pid)
        .eq("active", true)
        .order("sort_order"),
      client
        .from("rate_plans")
        .select("id, name, currency")
        .eq("property_id", pid)
        .eq("active", true)
        .order("name"),
      client
        .from("ota_reservation_links")
        .select("external_reservation_id, external_status, reservation_id, updated_at")
        .eq("property_id", pid)
        .eq("provider", provider)
        .order("updated_at", { ascending: false })
        .limit(10),
    ]);
  for (const r of [
    account,
    settings,
    all,
    attention,
    published,
    conflicts,
    mappings,
    types,
    plans,
    recent,
  ]) {
    if (r.error) {
      return {
        status: "retryable_failure",
        code: "channel_status_unavailable",
        message: "No se pudo leer el estado del canal. Intente de nuevo.",
        correlationId: crypto.randomUUID(),
      };
    }
  }
  const counts: Record<string, number> = {};
  for (const row of all.data ?? []) counts[row.state] = (counts[row.state] ?? 0) + 1;
  return {
    status: "ok",
    data: {
      provider,
      runtime: readOtaRuntime(provider),
      account: account.data,
      settings: settings.data,
      counts,
      lastPublishedAt: published.data?.completed_at ?? null,
      attention: (attention.data ?? []) as OtaJobRow[],
      conflicts: (conflicts.data ?? []) as unknown as OtaConflictRow[],
      mappings: mappings.data ?? [],
      roomTypes: types.data ?? [],
      ratePlans: plans.data ?? [],
      recent: recent.data ?? [],
    },
  };
}

/** Spanish text for an RPC error from the channel functions (never raw provider text). */
export function otaErrorMessage(error: {
  code?: string;
  message?: string;
  details?: string;
}): string {
  const detail = error.details ?? "";
  const byDetail: Record<string, string> = {
    reason_required: "Indique un motivo (al menos 3 caracteres).",
    account_ref_invalid:
      "La referencia de cuenta solo admite letras, números, punto, guion y guion bajo.",
    account_ref_in_use: "Esa referencia de cuenta ya está registrada.",
    access_state_invalid: "Estado de acceso no válido.",
    ari_window_invalid: "La ventana de publicación debe ser de 1 a 730 días.",
    external_id_invalid: "Los identificadores del canal solo admiten letras, números y . _ : -",
    external_id_in_use: "Ese par habitación/tarifa del canal ya está mapeado.",
    room_type_invalid: "Seleccione un tipo de habitación activo.",
    rate_plan_invalid: "Seleccione un plan de tarifas.",
    room_mapping_inconsistent:
      "Cada tipo de habitación debe usar una sola habitación del canal, y viceversa.",
    conflict_not_open: "Este conflicto ya fue resuelto.",
    provider_invalid: "Proveedor no válido.",
    reconciliation_required:
      "El resultado externo es desconocido: concilie con el proveedor antes de reintentar.",
    job_not_retryable: "Este trabajo no está en un estado que permita reintentar.",
    job_not_reconcilable: "Este trabajo no está pendiente de conciliación.",
  };
  if (error.code === "PT403" || error.message === "permission_denied") {
    return "No tiene permiso para esta acción.";
  }
  if (detail in byDetail) return byDetail[detail]!;
  if (error.code === "PT404") return "El registro ya no existe.";
  if (error.code === "PT422") return "La operación no es válida en el estado actual.";
  return "No se pudo completar la acción. No se asumió ningún resultado; intente de nuevo.";
}
