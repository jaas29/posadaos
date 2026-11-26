import "server-only";
import { redirect } from "next/navigation";
import type { Permission } from "@/contracts/access";
import { authorize } from "@/modules/access";
import { createPropertyConfigService } from "@/modules/property";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

export const CONFIG_PERMISSIONS: Permission[] = [
  "property.configure",
  "memberships.manage",
  "integrations.manage",
];

/** Staff member with at least one configuration permission (owners by default). */
export async function requireConfigStaff() {
  const ctx = await requireStaff();
  const client = await createUserClient();
  return {
    ...ctx,
    client,
    config: createPropertyConfigService(client, ctx.actor),
    can: (permission: Permission) => authorize(ctx.actor, permission),
    canAny: CONFIG_PERMISSIONS.some((p) => authorize(ctx.actor, p)),
  };
}

export async function requireConfigPage(permission: Permission) {
  const ctx = await requireConfigStaff();
  if (!ctx.canAny) redirect("/hoy");
  return { ...ctx, allowed: ctx.can(permission) };
}
