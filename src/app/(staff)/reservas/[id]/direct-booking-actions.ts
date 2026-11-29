"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

export async function confirmWebBooking(id: string, revision: number) {
  if (!z.uuid().safeParse(id).success || !z.int().positive().safeParse(revision).success)
    notFound();
  const { actor } = await requireStaff();
  const client = await createUserClient();
  const { error } = await client.rpc("confirm_direct_booking", {
    p_property_id: actor.property.id,
    p_reservation_id: id,
    p_revision: revision,
  });
  revalidatePath("/hoy");
  redirect(`/reservas/${id}?resultado=${error ? "confirmacion-pendiente" : "confirmada"}`);
}
