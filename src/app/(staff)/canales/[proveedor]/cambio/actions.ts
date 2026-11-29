"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { authorize } from "@/modules/access";
import { switchProvider, type SwitchProvider } from "@/modules/channels/switch-matching";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../../staff-context";

const change = z.object({
  action: z.enum(["start", "end", "link", "create", "discard"]),
  reason: z.string().trim().min(3).max(500),
  booking: z.uuid().optional(),
  token: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
  reservation: z.union([z.uuid(), z.literal("")]).optional(),
});

export async function changeSwitch(provider: SwitchProvider, form: FormData) {
  if (!switchProvider.safeParse(provider).success) redirect("/canales");
  const path = `/canales/${provider}/cambio` as const;
  const { actor } = await requireStaff();
  if (actor.role !== "owner" || !authorize(actor, "integrations.manage")) {
    redirect(`${path}?resultado=denegado`);
  }

  const parsed = change.safeParse(Object.fromEntries(form));
  if (!parsed.success) redirect(`${path}?resultado=datos`);
  const { action, reason, booking, token, reservation } = parsed.data;
  const client = await createUserClient();
  const result = await client.rpc("channel_switch_change", {
    p_property_id: actor.property.id,
    p_provider: provider,
    p_action: action,
    p_reason: reason,
    p_booking_id: booking,
    p_token: token,
    p_reservation_id: reservation || undefined,
  });
  revalidatePath(path);
  revalidatePath(`/canales/${provider}`);
  revalidatePath("/hoy");
  const outcome = (result.data as { outcome?: string } | null)?.outcome;
  const feedback = result.error
    ? result.error.message.startsWith("switch_")
      ? result.error.message
      : "error"
    : (outcome ?? "error");
  redirect(`${path}?resultado=${encodeURIComponent(feedback)}`);
}
