"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import {
  bookingStatus,
  idSchema,
  policiesSchema,
  policyKeys,
  roomInfoSchema,
} from "@/modules/direct-booking/contracts";
import type { Json } from "@/platform/supabase/database.types";
import type { ConfigFormState } from "../_lib/form-state";
import { requireConfigStaff } from "../_lib/services";

const settingsForm = z.object({
  revision: z.coerce.number().int().nonnegative(),
  enabled: z.boolean(),
  status: bookingStatus,
  plan: z.union([z.literal(""), idSchema]),
  maxRooms: z.coerce.number().int().min(1).max(8),
  maxNights: z.coerce.number().int().min(1).max(60),
  policies: policiesSchema,
  rooms: z.record(idSchema, roomInfoSchema),
  acknowledge: z.boolean(),
});

export async function saveSettings(
  _state: ConfigFormState,
  form: FormData,
): Promise<ConfigFormState> {
  const { actor, client, config } = await requireConfigStaff();
  const invalid = (message: string): ConfigFormState => ({ status: "error", message });
  if (actor.role !== "owner") return invalid("Solo el propietario puede guardar estas opciones.");
  const types = await config.listRoomTypes();
  if (!types) return invalid("No se pudieron leer los tipos de habitación. Intente de nuevo.");
  const policies = (language: "es" | "en") =>
    Object.fromEntries(policyKeys.map((key) => [key, form.get(`${language}-${key}`)]));
  const settings = settingsForm.safeParse({
    revision: form.get("revision"),
    enabled: form.get("enabled") === "on",
    status: form.get("status"),
    plan: form.get("plan"),
    maxRooms: form.get("maxRooms"),
    maxNights: form.get("maxNights"),
    policies: { es: policies("es"), en: policies("en") },
    rooms: Object.fromEntries(
      types.flatMap(({ id }) => {
        const es = form.get(`${id}-es`);
        if (es === null) return [];
        return [
          [
            id,
            {
              sell: form.get(`${id}-sell`) === "on",
              es,
              en: form.get(`${id}-en`),
              photo: form.get(`${id}-photo`),
            },
          ],
        ];
      }),
    ),
    acknowledge: form.get("acknowledge") === "on",
  });
  if (!settings.success)
    return invalid("Revise los límites, las políticas y los enlaces HTTPS de las fotos.");
  const s = settings.data;
  const { error } = await client.rpc("save_direct_booking_settings", {
    p_property_id: actor.property.id,
    p_revision: s.revision,
    p_enabled: s.enabled,
    p_booking_status: s.status,
    p_rate_plan_id: s.plan || (null as unknown as string),
    p_max_rooms: s.maxRooms,
    p_max_nights: s.maxNights,
    p_policies: s.policies as Json,
    p_rooms: s.rooms as Json,
    p_acknowledge: s.acknowledge,
  });
  if (error?.message === "stale_revision")
    return invalid("La configuración cambió. Recargue la página y revise los valores guardados.");
  if (error?.message === "policies_required")
    return invalid(
      "Complete las cuatro políticas del hotel en español e inglés para activar las reservas.",
    );
  if (error?.message === "activation_requirements")
    return invalid(
      "Para activar, confirme el aviso, seleccione un plan CRC y un tipo activo. PosadaOS debe gestionar el inventario y la moneda base debe ser CRC.",
    );
  if (error?.message === "invalid_rate_plan")
    return invalid("Seleccione un plan de tarifas CRC activo de esta propiedad.");
  if (error) return invalid("No se pudo guardar la configuración. Intente de nuevo.");
  redirect("/configuracion/reservas-directas?guardado=1");
}
