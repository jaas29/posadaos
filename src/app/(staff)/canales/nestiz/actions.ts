"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { authorize } from "@/modules/access";
import { createNestizClient } from "@/modules/channels/nestiz/client";
import { readNestizConfig } from "@/modules/channels/nestiz/config";
import { prepareNestizCutover, type CutoverResult } from "@/modules/channels/nestiz/cutover";
import { callbackChannelPool } from "@/platform/runtime-db.server";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

export async function resolveNestizConflict(form: FormData) {
  const { actor } = await requireStaff();
  if (actor.role !== "owner" || !authorize(actor, "integrations.manage")) {
    redirect("/canales/nestiz?resultado=denegado#conflictos");
  }
  const client = await createUserClient();
  const { error } = await client.rpc("nestiz_resolve_conflict", {
    p_property_id: actor.property.id,
    p_conflict_id: String(form.get("conflictId") ?? ""),
    p_reason: String(form.get("reason") ?? ""),
  });
  const result = error ? (error.details === "reason_required" ? "motivo" : "error") : "resuelto";
  redirect(`/canales/nestiz?resultado=${encodeURIComponent(result)}#conflictos`);
}

export type CutoverFormState = { result?: CutoverResult; error?: string };

export async function prepareCutoverAction(
  _previous: CutoverFormState,
  form: FormData,
): Promise<CutoverFormState> {
  const { actor } = await requireStaff();
  if (actor.role !== "owner" || !authorize(actor, "integrations.manage")) {
    return { error: "Solo el propietario puede preparar el cambio a Nestiz." };
  }
  const config = readNestizConfig();
  if (config.state !== "configured") return { error: config.message };
  const client = await createUserClient();
  const propertyId = actor.property.id;
  const [account, mappings, pool] = await Promise.all([
    client
      .from("channel_accounts")
      .select("id")
      .eq("property_id", propertyId)
      .eq("provider", "nestiz")
      .eq("channel", "nestiz")
      .eq("account_ref", config.accountRef)
      .eq("enabled", true)
      .maybeSingle(),
    client
      .from("ota_product_mappings")
      .select("external_room_id")
      .eq("property_id", propertyId)
      .eq("provider", "nestiz"),
    callbackChannelPool(),
  ]);
  if (account.error || mappings.error || !pool) {
    return { error: "No se pudo consultar la configuración de Nestiz. Intente de nuevo." };
  }
  if (!account.data) return { error: "Habilite la cuenta Nestiz de prueba de esta propiedad." };
  const token = form.get("token");
  const apply = form.get("intent") === "apply";
  if (apply && (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))) {
    return { error: "Revise la vista previa antes de aplicar." };
  }
  try {
    const result = await prepareNestizCutover({
      actor,
      sql: pool,
      client: createNestizClient(config),
      accountRef: config.accountRef,
      listings: mappings.data.map((row) => row.external_room_id),
      expected: apply ? String(token) : undefined,
    });
    if (result.applied) refresh();
    return { result };
  } catch (error) {
    return {
      error:
        error instanceof Error && error.name === "NestizCutoverError"
          ? error.message
          : "No se pudo preparar el cambio. Actualice la vista y revise el estado antes de reintentar.",
    };
  }
}
