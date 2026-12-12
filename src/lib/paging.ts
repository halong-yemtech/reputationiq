/** Parameters that belong to paging; changing a filter drops them. */
export const PAGING_PARAMS = ["cursor", "page"] as const;

/** The page number from the URL (1-based). */
export function pageNumber(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  return Math.max(1, Number.parseInt(raw ?? "1", 10) || 1);
}

/** Next-page URL for a keyset-paged list: keeps the filters, sets the cursor and the page number. */
export function nextPageHref(
  path: string,
  filters: Record<string, string | undefined>,
  cursor: string | null,
  page: number,
): string | null {
  if (!cursor) return null;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) {
    if (v && !(PAGING_PARAMS as readonly string[]).includes(k)) params.set(k, v);
  }
  params.set("cursor", cursor);
  params.set("page", String(page + 1));
  return `${path}?${params.toString()}`;
}
