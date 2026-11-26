import "server-only";
import { createExperienceService } from "@/modules/experiences";
import { createFinanceService } from "@/modules/finance";
import { createGuestService } from "@/modules/reservations";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

/** Experiences service for the signed-in staff member, wired to finance/reservation interfaces. */
export async function requireExperienceStaff() {
  const context = await requireStaff();
  const client = await createUserClient();
  const finance = createFinanceService(client, context.actor);
  return {
    ...context,
    finance,
    guests: createGuestService(client, context.actor),
    experiences: createExperienceService(client, context.actor, {
      finance,
      reservations: context.reservations,
    }),
  };
}
