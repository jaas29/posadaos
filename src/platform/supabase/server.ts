import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getPublicConfig } from "@/platform/config";
import type { AppSupabaseClient } from "./types";

/**
 * User-scoped server client: every query runs as the signed-in staff member, so
 * RLS and the SQL functions' permission checks apply. No privileged key is used.
 */
export async function createUserClient(): Promise<AppSupabaseClient> {
  const config = getPublicConfig();
  const cookieStore = await cookies();
  return createServerClient(
    config.NEXT_PUBLIC_SUPABASE_URL,
    config.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Server Components cannot set cookies; the proxy refreshes the session.
          }
        },
      },
    },
  );
}
