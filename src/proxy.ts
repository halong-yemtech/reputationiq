import { NextResponse, type NextRequest } from "next/server";
import { isDrawerStaticSibling } from "@/lib/navigation/drawer-routes";
import { updateSession } from "@/lib/supabase/proxy";

/** Routes reachable without a session. Everything else requires sign-in. */
const PUBLIC_PATHS = [/^\/login$/, /^\/auth\//, /^\/u\/[A-Za-z0-9_.-]+$/, /^\/agree\/[A-Za-z0-9_.-]+$/];

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Static pages beside a drawer-enabled record route always open as pages (see drawer-routes.ts).
  const { response, userId } = await updateSession(request, {
    dropRequestHeaders: isDrawerStaticSibling(pathname) ? ["next-url"] : [],
  });
  const isPublic = PUBLIC_PATHS.some((pattern) => pattern.test(pathname));

  const redirectTo = (path: string, params?: Record<string, string>) => {
    const url = request.nextUrl.clone();
    url.pathname = path;
    url.search = "";
    for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, value);
    const redirect = NextResponse.redirect(url);
    // Carry refreshed auth cookies and their no-store headers onto the redirect.
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    const cacheControl = response.headers.get("cache-control");
    if (cacheControl) redirect.headers.set("cache-control", cacheControl);
    return redirect;
  };

  if (!userId && !isPublic) {
    return redirectTo("/login", pathname === "/" ? undefined : { next: `${pathname}${search}` });
  }
  if (userId && pathname === "/login") {
    return redirectTo("/");
  }
  return response;
}

export const config = {
  matcher: [
    // Skip static assets and machine endpoints (the worker authenticates with its own bearer secret).
    // Email webhooks verify their signature; unsubscribe endpoints verify a signed token.
    "/((?!_next/static|_next/image|favicon.ico|api/internal|api/health|api/webhooks|api/unsubscribe|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
