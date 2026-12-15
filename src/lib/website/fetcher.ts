/**
 * The page fetcher website email lookups use. The real one is server-only
 * (src/server/website, through src/server/http/safe-fetch.ts) and registered
 * by the worker route; with nothing registered, lookups of real sites fail
 * closed. Tests register their own.
 */

export type PageFetchErrorKind = "blocked" | "redirected_elsewhere" | "unreachable" | "timeout" | "too_large" | "invalid";

export class PageFetchError extends Error {
  constructor(
    readonly kind: PageFetchErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "PageFetchError";
  }
}

export interface PageFetchResult {
  status: number;
  /** The URL that answered, after redirects. */
  url: string;
  contentType: string | null;
  /** Body text for HTML and plain-text answers; empty for anything else. */
  text: string;
}

export interface PageFetchOptions {
  /** The only hosts the request (and any redirect) may reach. */
  allowedHosts: readonly string[];
  timeoutMs: number;
  signal: AbortSignal;
}

export type PageFetcher = (url: string, options: PageFetchOptions) => Promise<PageFetchResult>;

let registered: PageFetcher | null = null;

export function registerPageFetcher(fetcher: PageFetcher): void {
  registered = fetcher;
}

export function pageFetcher(): PageFetcher | null {
  return registered;
}
