import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import type { Actor } from "@/contracts/access";
import { getActor } from "@/modules/access";
import { createReservationService } from "@/modules/reservations";
import { preferredPropertyId } from "@/platform/current-property";
import { createUserClient } from "@/platform/supabase/server";

export type StaffContext =
  | { status: "ok"; actor: Actor; reservations: ReturnType<typeof createReservationService> }
  | { status: "no_access"; message: string };

/** Resolves the signed-in staff member once per request; anonymous users go to login. */
export const getStaffContext = cache(async (): Promise<StaffContext> => {
  const client = await createUserClient();
  const result = await getActor(client, await preferredPropertyId());
  if (result.status === "ok") {
    return {
      status: "ok",
      actor: result.data,
      reservations: createReservationService(client, result.data),
    };
  }
  if (result.status === "denied" && result.code === "not_authenticated") redirect("/ingresar");
  return { status: "no_access", message: result.message };
});

export async function requireStaff() {
  const context = await getStaffContext();
  if (context.status !== "ok") redirect("/ingresar");
  return context;
}
