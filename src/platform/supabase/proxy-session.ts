import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getPublicConfig } from "@/platform/config";

// /pago/: guest-facing hosted checkout (simulated test provider) and payment return pages.
const PUBLIC_PATHS = ["/ingresar", "/pago/"];

/**
 * Refreshes the Supabase session cookie on each request and redirects anonymous
 * visitors to the login page. This is an optimistic check only: pages and SQL
 * functions authorize again with the user's own session.
 */
export async function updateSession(request: NextRequest) {
  // Public guest booking page: no session needed. It runs on the edge, so it must not touch the
  // database here; the page itself returns 404 for unknown or disabled properties.
  if (request.nextUrl.pathname.startsWith("/reservar/")) return NextResponse.next();
  const config = getPublicConfig();
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    config.NEXT_PUBLIC_SUPABASE_URL,
    config.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
          for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
        },
      },
    },
  );

  // Do not run code between client creation and getClaims(); it validates the JWT.
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);
  const path = request.nextUrl.pathname;

  if (!signedIn && path !== "/bienvenida" && !PUBLIC_PATHS.some((p) => path.startsWith(p))) {
    const url = request.nextUrl.clone();
    url.pathname = "/ingresar";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return response;
}
