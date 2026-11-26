import type { NextRequest } from "next/server";
import { updateSession } from "@/platform/supabase/proxy-session";

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

// Provider callbacks under /api/canales/ have no staff session: they authenticate each
// request with their own signature check (P11 e-mail webhook), so the session proxy skips them.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/canales/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
