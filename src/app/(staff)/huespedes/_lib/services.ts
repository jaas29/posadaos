import "server-only";
import { createFinanceService } from "@/modules/finance";
import { createGuestService, createStayService } from "@/modules/reservations";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

/**
 * Guest and stay services for the signed-in staff member (user-scoped client). The stay
 * service reads balances through P07's FinanceReadService; failures/unreconciled stay unknown.
 */
export async function requireGuestStaff() {
  const context = await requireStaff();
  const client = await createUserClient();
  return {
    ...context,
    guests: createGuestService(client, context.actor),
    stays: createStayService(client, context.actor, createFinanceService(client, context.actor)),
  };
}
