/*
 * Record pages open in a drawer over the current page when reached by a link
 * (intercepting routes under src/app/(app)/@drawer). Opening the URL directly
 * or refreshing shows the full page.
 *
 * Next.js models interception as rewrites that run before the file system, so
 * `/businesses/:businessId` would also capture a static sibling such as
 * `/businesses/duplicates`. The proxy drops the interception header for these
 * paths, so they always open as normal pages. Add a path here whenever a
 * static page is added next to a record route that has a drawer.
 *
 * Dropping that header changes the hash Next checks against the `_rsc`
 * search parameter, so `experimental.validateRSCRequestHeaders` is off in
 * next.config.ts; with it on, every navigation to these pages failed.
 */
export const DRAWER_STATIC_SIBLINGS: ReadonlySet<string> = new Set([
  "/admin/integrations/new",
  "/businesses/duplicates",
  "/cases/evidence",
  "/discovery/new",
  "/email/campaigns/new",
  "/negotiations/decisions",
  "/opportunities/scoring",
]);

/** Whether a request for this path must not be intercepted into the drawer. */
export function isDrawerStaticSibling(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "").replace(/\.rsc$/, "") : pathname;
  return DRAWER_STATIC_SIBLINGS.has(path);
}
