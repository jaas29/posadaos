import "server-only";
import { cookies } from "next/headers";

// Which of the signed-in user's properties the staff screens act in. The cookie is only a
// preference: getActor still requires an active membership in that property and falls back
// to another active membership (or no access) otherwise.
export const CURRENT_PROPERTY_COOKIE = "posada_propiedad";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function preferredPropertyId(): Promise<string | undefined> {
  const value = (await cookies()).get(CURRENT_PROPERTY_COOKIE)?.value;
  return value && UUID.test(value) ? value : undefined;
}

export async function setPreferredProperty(propertyId: string): Promise<void> {
  if (!UUID.test(propertyId)) return;
  (await cookies()).set(CURRENT_PROPERTY_COOKIE, propertyId, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.POSADA_ENV_MODE === "live",
    maxAge: 60 * 60 * 24 * 180,
  });
}

export async function clearPreferredProperty(): Promise<void> {
  (await cookies()).delete(CURRENT_PROPERTY_COOKIE);
}
