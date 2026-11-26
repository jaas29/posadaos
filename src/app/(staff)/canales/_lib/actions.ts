"use server";

// Owner operator actions for one OTA provider. Every action calls an audited SQL function
// that rechecks integrations.manage (and property); outcomes return to the page as a code.
import type { Route } from "next";
import { redirect } from "next/navigation";
import { authorize } from "@/modules/access";
import { isOtaProvider, otaErrorMessage, type OtaProvider } from "@/modules/channels/ota";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "").trim();

function back(provider: OtaProvider, params: Record<string, string>): never {
  redirect(`/canales/${provider}?${new URLSearchParams(params).toString()}` as Route);
}

async function context(formData: FormData) {
  const provider = field(formData, "provider");
  if (!isOtaProvider(provider)) redirect("/canales" as Route);
  const { actor } = await requireStaff();
  if (!authorize(actor, "integrations.manage")) {
    back(provider, { error: "No tiene permiso para gestionar canales." });
  }
  return { provider, actor, client: await createUserClient() };
}

async function run(
  provider: OtaProvider,
  ok: string,
  call: PromiseLike<{ error: { code?: string; message?: string; details?: string } | null }>,
): Promise<never> {
  const { error } = await call;
  if (error) back(provider, { error: otaErrorMessage(error) });
  back(provider, { resultado: ok });
}

export async function configureAccountAction(formData: FormData) {
  const { provider, actor, client } = await context(formData);
  const days = Number(field(formData, "ariWindowDays"));
  await run(
    provider,
    "configuracion",
    client.rpc("ota_account_configure", {
      p_property_id: actor.property.id,
      p_provider: provider,
      p_account_ref: field(formData, "accountRef"),
      p_enabled: formData.get("enabled") === "si",
      p_access_state: field(formData, "accessState"),
      p_ari_window_days: Number.isInteger(days) ? days : 365,
      p_reason: field(formData, "reason"),
    }),
  );
}

export async function setMappingAction(formData: FormData) {
  const { provider, actor, client } = await context(formData);
  await run(
    provider,
    "mapeo",
    client.rpc("ota_mapping_set", {
      p_property_id: actor.property.id,
      p_provider: provider,
      p_room_type_id: field(formData, "roomTypeId"),
      p_rate_plan_id: field(formData, "ratePlanId"),
      p_external_room_id: field(formData, "externalRoomId"),
      p_external_rate_id: field(formData, "externalRateId"),
      p_reason: field(formData, "reason") || "Mapeo de productos del canal",
    }),
  );
}

export async function removeMappingAction(formData: FormData) {
  const { provider, actor, client } = await context(formData);
  await run(
    provider,
    "mapeo-eliminado",
    client.rpc("ota_mapping_remove", {
      p_property_id: actor.property.id,
      p_mapping_id: field(formData, "mappingId"),
      p_reason: "Mapeo eliminado por el propietario",
    }),
  );
}

export async function fullSyncAction(formData: FormData) {
  const { provider, actor, client } = await context(formData);
  await run(
    provider,
    "sincronizacion",
    client.rpc("ota_ari_request_full_sync", {
      p_property_id: actor.property.id,
      p_provider: provider,
      p_reason: field(formData, "reason"),
    }),
  );
}

export async function resumeParkedAction(formData: FormData) {
  const { provider, actor, client } = await context(formData);
  await run(
    provider,
    "reanudado",
    client.rpc("channel_resume_parked", {
      p_property_id: actor.property.id,
      p_provider: provider,
      p_account_ref: field(formData, "accountRef"),
      p_reason: field(formData, "reason"),
    }),
  );
}

export async function retryJobAction(formData: FormData) {
  const { provider, actor, client } = await context(formData);
  await run(
    provider,
    "reintento",
    client.rpc("channel_operator_retry", {
      p_property_id: actor.property.id,
      p_job_id: field(formData, "jobId"),
      p_extra: 3,
      p_reason: field(formData, "reason"),
    }),
  );
}

export async function reconcileJobAction(formData: FormData) {
  const { provider, actor, client } = await context(formData);
  const resolution = field(formData, "resolution");
  if (!["confirmed_delivered", "confirmed_not_delivered", "abandon"].includes(resolution)) {
    back(provider, { error: "Seleccione una resolución." });
  }
  await run(
    provider,
    "conciliado",
    client.rpc("channel_reconcile", {
      p_property_id: actor.property.id,
      p_job_id: field(formData, "jobId"),
      p_resolution: resolution,
      p_reason: field(formData, "reason"),
    }),
  );
}

export async function resolveConflictAction(formData: FormData) {
  const { provider, actor, client } = await context(formData);
  const action = field(formData, "intent") === "retry" ? "retry" : "dismiss";
  const { data, error } = await client.rpc("ota_conflict_resolve", {
    p_property_id: actor.property.id,
    p_conflict_id: field(formData, "conflictId"),
    p_action: action,
    p_reason: field(formData, "reason"),
  });
  if (error) back(provider, { error: otaErrorMessage(error) });
  const outcome = (data as { outcome?: string } | null)?.outcome ?? "";
  back(provider, {
    resultado:
      action === "dismiss"
        ? "conflicto-descartado"
        : outcome === "conflict"
          ? "conflicto-persiste"
          : "conflicto-aplicado",
  });
}
