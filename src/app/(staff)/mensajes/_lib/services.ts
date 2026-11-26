import "server-only";
import { createMessagingService } from "@/modules/messaging";
import { createGuestService } from "@/modules/reservations";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";
import {
  loadChannelModes,
  loadWhatsAppTemplates,
  serverEmailDispatch,
  serverWhatsAppDispatch,
} from "./channel-modes";

/** Messaging service for the signed-in staff member, reading guests via the public guest service. */
export async function requireMessagingStaff() {
  const context = await requireStaff();
  const client = await createUserClient();
  const guests = createGuestService(client, context.actor);
  return {
    ...context,
    guests,
    messaging: createMessagingService(client, context.actor, {
      guests,
      emailDispatch: serverEmailDispatch(),
      whatsappDispatch: serverWhatsAppDispatch(),
    }),
    channelModes: () => loadChannelModes(client, context.actor),
    whatsappTemplates: () => loadWhatsAppTemplates(client, context.actor),
  };
}
