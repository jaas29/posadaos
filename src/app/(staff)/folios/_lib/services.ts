import "server-only";
import { createFinanceService } from "@/modules/finance";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

/** Finance service for the signed-in staff member (user-scoped client; SQL rechecks access). */
export async function requireFinanceStaff() {
  const context = await requireStaff();
  const client = await createUserClient();
  return { ...context, finance: createFinanceService(client, context.actor) };
}
