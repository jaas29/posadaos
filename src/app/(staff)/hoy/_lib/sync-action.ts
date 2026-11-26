"use server";

import { revalidatePath } from "next/cache";
import { createCloudbedsService } from "@/modules/cloudbeds";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

export interface SyncState {
  tone: "success" | "error" | null;
  message: string;
}

export async function syncCloudbedsAction(): Promise<SyncState> {
  const { actor } = await requireStaff();
  const result = await createCloudbedsService(await createUserClient(), actor).sync();
  revalidatePath("/hoy");
  revalidatePath("/calendario");
  if (result.status !== "ok") return { tone: "error", message: result.message };
  const { reservations, requests } = result.data;
  return {
    tone: "success",
    message: `Listo: ${reservations} ${reservations === 1 ? "reserva actualizada" : "reservas actualizadas"} con ${requests} ${requests === 1 ? "consulta" : "consultas"} a Cloudbeds.`,
  };
}

export async function setInventorySourceAction(
  _previous: SyncState,
  form: FormData,
): Promise<SyncState> {
  const { actor } = await requireStaff();
  const client = await createUserClient();
  const revision = Number(form.get("revision"));
  if (!Number.isInteger(revision) || revision < 0)
    return { tone: "error", message: "Revisión inválida. Recargue la página." };
  const { error } = await client.rpc("set_inventory_source", {
    p_property_id: actor.property.id,
    p_mode: String(form.get("mode")),
    p_expected_revision: revision,
    p_reason: String(form.get("reason") ?? ""),
    p_reconciled: form.get("reconciled") === "on",
  });
  if (error)
    return {
      tone: "error",
      message:
        "No se cambió la fuente. Verifique permisos, conciliación y revisión; espere si hay una sincronización activa.",
    };
  revalidatePath("/hoy");
  revalidatePath("/calendario");
  return { tone: "success", message: "Fuente actualizada y registrada en la auditoría." };
}
