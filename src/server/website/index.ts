import "server-only";
import { PageFetchError, registerPageFetcher, type PageFetchErrorKind } from "@/lib/website/fetcher";
import { SafeFetchError, safeFetchPage, type SafeFetchErrorKind } from "@/server/http/safe-fetch";

/**
 * Installs the page fetcher for website email lookups. Importing this module
 * only makes reading possible: a lookup of a real business still needs an
 * owner to have turned website lookups on (public.email_lookup_begin checks
 * it for every job). Imported by the worker route only.
 */

const USER_AGENT = "Mozilla/5.0 (compatible; ReputationIQ/1.0; business contact details lookup; obeys robots.txt)";

const KIND: Record<SafeFetchErrorKind, PageFetchErrorKind> = {
  invalid_url: "invalid",
  host_not_allowed: "redirected_elsewhere",
  redirect_blocked: "redirected_elsewhere",
  address_blocked: "blocked",
  too_large: "too_large",
  not_json: "invalid",
  timeout: "timeout",
  network: "unreachable",
};

registerPageFetcher(async (url, options) => {
  try {
    const page = await safeFetchPage(url, {
      allowedHosts: options.allowedHosts,
      userAgent: USER_AGENT,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
    return { status: page.status, url: page.url, contentType: page.contentType, text: page.text };
  } catch (error) {
    if (error instanceof SafeFetchError) throw new PageFetchError(KIND[error.kind], error.message);
    throw error;
  }
});

export {};
