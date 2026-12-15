import { notFound } from "next/navigation";

/**
 * Fallback for the (app) layout's implicit children slot. It exists because
 * the @drawer slot has a catch-all page: with strict route matching (Next 16.5)
 * a route whose children slot has neither a page nor a default is dropped, and
 * that took /login, /onboarding, /agree/… and /u/… with it (404 in dev). On a
 * full load with no matching page it shows the 404 page, as before.
 */
export default function AppDefault() {
  notFound();
}
