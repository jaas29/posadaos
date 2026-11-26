// Public, browser-safe inventory-source interface. Keep provider/runtime imports in index.ts;
// rates and reservation consumers also use this boundary from client-side module barrels.
import { z } from "zod";
import type { OperationResult } from "@/contracts/result";
import type { AppSupabaseClient } from "@/platform/supabase/types";

export const COMPANION_MESSAGE =
  "Cloudbeds es la fuente de inventario de esta propiedad. Consulte disponibilidad, cotice y cambie reservas en Cloudbeds; esta copia no permite vender habitaciones.";
export const companionUnavailable = () =>
  ({
    status: "provider_pending",
    code: "cloudbeds_authoritative",
    message: COMPANION_MESSAGE,
  }) as const;
export const readFailure = (message: string): OperationResult<never> => ({
  status: "retryable_failure",
  code: "cloudbeds_read_failed",
  message,
  correlationId: crypto.randomUUID(),
});
const sourceSchema = z.object({
  mode: z.enum(["posadaos", "cloudbeds"]),
  revision: z.number().int().nonnegative(),
});
export type InventorySource = z.infer<typeof sourceSchema>;
export async function readInventorySource(
  client: AppSupabaseClient,
  propertyId: string,
): Promise<OperationResult<InventorySource>> {
  const { data, error } = await client.rpc("read_inventory_source", { p_property_id: propertyId });
  if (error?.code === "PT403" || error?.code === "PT401")
    return {
      status: "denied",
      code: "permission_denied",
      message: "No tiene acceso a la fuente de inventario de esta propiedad.",
    };
  if (error)
    return readFailure("No se pudo verificar la fuente de inventario. No confirme disponibilidad.");
  const parsed = sourceSchema.safeParse(data);
  return parsed.success
    ? { status: "ok", data: parsed.data }
    : readFailure("La fuente de inventario no es válida. No confirme disponibilidad.");
}
/** Mandatory guard for database-backed quotes; configuration reads stay available. */
export async function checkLocalSelling(
  client: AppSupabaseClient,
  propertyId: string,
): Promise<OperationResult<null>> {
  const source = await readInventorySource(client, propertyId);
  if (source.status !== "ok") return source;
  return source.data.mode === "cloudbeds" ? companionUnavailable() : { status: "ok", data: null };
}
