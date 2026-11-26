// Access module public interface: resolve the acting staff member and authorize actions.
// Database functions and RLS repeat these checks; this module never grants access alone.
import type { Actor, Permission, StaffRole } from "@/contracts/access";
import { PERMISSIONS } from "@/contracts/access";
import type { OperationResult } from "@/contracts/result";
import type { AppSupabaseClient } from "@/platform/supabase/types";

const KNOWN = new Set<string>(PERMISSIONS);

/**
 * Returns the signed-in staff member for one property, or a denied result when the
 * session is missing/expired or the user has no active membership.
 */
export async function getActor(
  client: AppSupabaseClient,
  preferredPropertyId?: string,
): Promise<OperationResult<Actor>> {
  const { data: claimsData, error: claimsError } = await client.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (claimsError || !userId) {
    return {
      status: "denied",
      code: "not_authenticated",
      message: "Su sesión no es válida o expiró. Ingrese de nuevo.",
    };
  }

  const { data: memberships, error } = await client
    .from("memberships")
    .select(
      "role, display_name, property_id, properties(id, slug, name, timezone, default_currency, is_fixture), membership_grants(permission)",
    )
    .eq("user_id", userId)
    .eq("active", true);

  if (error) {
    return {
      status: "retryable_failure",
      code: "membership_lookup_failed",
      message: "No se pudo verificar su acceso. Intente de nuevo.",
      correlationId: crypto.randomUUID(),
    };
  }

  const usable = (memberships ?? [])
    .filter((m) => m.properties)
    .sort((a, b) => (a.properties!.name < b.properties!.name ? -1 : 1));
  const membership =
    usable.find((m) => m.property_id === preferredPropertyId) ?? usable[0] ?? undefined;
  if (!membership || !membership.properties) {
    return {
      status: "denied",
      code: "permission_denied",
      message: "Su usuario no tiene acceso activo a ningún hotel.",
    };
  }

  const role = membership.role as StaffRole;
  const { data: rolePermissions } = await client
    .from("role_permissions")
    .select("permission")
    .eq("role", role);

  const permissions = new Set<Permission>();
  for (const { permission } of [...(rolePermissions ?? []), ...membership.membership_grants]) {
    if (KNOWN.has(permission)) permissions.add(permission as Permission);
  }

  const property = membership.properties;
  return {
    status: "ok",
    data: {
      userId,
      email: typeof claimsData.claims.email === "string" ? claimsData.claims.email : null,
      displayName: membership.display_name,
      role,
      permissions,
      property: {
        id: property.id,
        slug: property.slug,
        name: property.name,
        timezone: property.timezone,
        defaultCurrency: property.default_currency,
        isFixture: property.is_fixture,
      },
    },
  };
}

/** UI-level check; the database enforces the same permission on every mutation. */
export function authorize(actor: Actor, permission: Permission): boolean {
  return actor.permissions.has(permission);
}
