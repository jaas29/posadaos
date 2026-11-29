import type { NextRequest } from "next/server";
import { updateSession } from "@/platform/supabase/proxy-session";

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

// Provider callbacks under /api/canales/ have no staff session: they authenticate each
// request independently. The worker trigger also authenticates without a staff session.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/canales/|api/worker/tick(?:/|$)|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
