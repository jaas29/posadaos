"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorize } from "@/modules/access";
import {
  AIOSELL_PROVIDER,
  readAiosellConfig,
  sandboxOccupancy,
} from "@/modules/channels/aiosell/config";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

const detail = "/canales/aiosell";
const reasonSchema = z.string().trim().min(3).max(500);

export async function updateAiosell(form: FormData) {
  const { actor } = await requireStaff();
  if (!authorize(actor, "integrations.manage")) redirect(`${detail}?resultado=denegado`);
  const reason = reasonSchema.safeParse(form.get("reason"));
  if (!reason.success) redirect(`${detail}?resultado=motivo`);
  const client = await createUserClient();
  const p_property_id = actor.property.id;
  const p_reason = reason.data;
  const action = form.get("action");
  let failed: boolean;

  switch (action) {
    case "enable":
    case "disable": {
      if (action === "enable" && readAiosellConfig().state !== "configured") {
        redirect(`${detail}?resultado=configuracion`);
      }
      const result = await client.rpc("aiosell_configure", {
        p_property_id,
        p_enabled: action === "enable",
        p_reason,
      });
      failed = !!result.error;
      break;
    }
    case "map": {
      const values = z
        .object({
          roomTypeId: z.uuid(),
          ratePlanId: z.uuid(),
          roomCode: z.string(),
          rateplanCode: z.string(),
        })
        .safeParse(Object.fromEntries(form));
      if (!values.success) redirect(`${detail}?resultado=datos`);
      const { roomTypeId, ratePlanId, roomCode, rateplanCode } = values.data;
      if (!sandboxOccupancy(roomCode, rateplanCode)) redirect(`${detail}?resultado=datos`);
      const result = await client.rpc("ota_mapping_set", {
        p_property_id,
        p_provider: AIOSELL_PROVIDER,
        p_room_type_id: roomTypeId,
        p_rate_plan_id: ratePlanId,
        p_external_room_id: roomCode,
        p_external_rate_id: rateplanCode,
        p_reason,
      });
      failed = !!result.error;
      break;
    }
    case "unmap": {
      const id = z.uuid().safeParse(form.get("id"));
      if (!id.success) redirect(`${detail}?resultado=datos`);
      const mapping = await client
        .from("ota_product_mappings")
        .select("id")
        .eq("property_id", p_property_id)
        .eq("provider", AIOSELL_PROVIDER)
        .eq("id", id.data)
        .maybeSingle();
      if (!mapping.data || mapping.error) redirect(`${detail}?resultado=datos`);
      const result = await client.rpc("ota_mapping_remove", {
        p_property_id,
        p_mapping_id: id.data,
        p_reason,
      });
      failed = !!result.error;
      break;
    }
    case "retry":
    case "dismiss": {
      const id = z.uuid().safeParse(form.get("id"));
      if (!id.success) redirect(`${detail}?resultado=datos`);
      const conflict = await client
        .from("ota_reservation_conflicts")
        .select("id")
        .eq("property_id", p_property_id)
        .eq("provider", AIOSELL_PROVIDER)
        .eq("id", id.data)
        .maybeSingle();
      if (!conflict.data || conflict.error) redirect(`${detail}?resultado=datos`);
      const result = await client.rpc("ota_conflict_resolve", {
        p_property_id,
        p_conflict_id: id.data,
        p_action: action,
        p_reason,
      });
      const outcome = (result.data as { outcome?: string } | null)?.outcome;
      failed = !!result.error || !outcome || outcome === "conflict" || outcome === "stale";
      break;
    }
    default:
      redirect(`${detail}?resultado=datos`);
  }

  revalidatePath("/canales");
  revalidatePath("/hoy");
  revalidatePath(detail);
  redirect(`${detail}?resultado=${failed ? "error" : "guardado"}`);
}
