import "server-only";
import {
  BUSINESS_LIST_CAP,
  BUSINESS_PAGE_SIZES,
  decodeBusinessCursor,
  encodeBusinessCursor,
  fetchBusinessListExtras,
  fetchBusinessPage,
  fetchBusinesses,
  QueryError,
  usesBusinessListV2,
  type BusinessFilters,
  type BusinessListExtra,
  type BusinessListRow,
  type BusinessStage,
  type WebsiteCheck,
} from "@/lib/data/queries";
import { nextPageHref, pageNumber } from "@/lib/paging";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface BusinessView extends BusinessListRow {
  /** Street, ABN, contacts and retrieved reviews; undefined when they could not be loaded. */
  extra: BusinessListExtra | undefined;
  /** Relationship stage; undefined when the database cannot work it out yet. */
  stage: BusinessStage | undefined;
  /** Whether the domain resolves and the site responds: null without a website, undefined when not loaded. */
  websiteCheck: WebsiteCheck | null | undefined;
}

export type BusinessPaging =
  | { mode: "pages"; page: number; pageSize: number; pageCount: number }
  /** Databases without migration 20261212000200: keyset paging, Previous and Next only. */
  | { mode: "cursor"; pageNo: number; pageSize: number; nextHref: string | null };

export interface BusinessList {
  rows: BusinessView[];
  total: number | null | undefined;
  totalCapped: boolean;
  paging: BusinessPaging;
  extrasFailed: boolean;
  /** Rating sort or a rating, review, email or website filter was asked for, but the database cannot apply it yet. */
  needsMigration: boolean;
}

/** The filters every version of the list understands. */
function basicFilters(filters: Omit<BusinessFilters, "cursor">): Omit<BusinessFilters, "cursor"> {
  const rating = filters.sort === "rating";
  return {
    q: filters.q,
    status: filters.status,
    synthetic: filters.synthetic,
    state: filters.state,
    industry_key: filters.industry_key,
    sort: rating ? undefined : filters.sort,
    dir: rating ? undefined : filters.dir,
  };
}

/** When the database last said it has no list_businesses_page; asked again after a few minutes. */
let pageCallMissingAt = 0;
const MISSING_RETRY_MS = 5 * 60_000;

export function pageSizeFrom(value: string | undefined): number {
  const size = Number.parseInt(value ?? "", 10);
  return (BUSINESS_PAGE_SIZES as readonly number[]).includes(size) ? size : 50;
}

/**
 * One page of the businesses list with every column it shows. Uses
 * list_businesses_page (one call: numbered pages, contacts, reviews and the
 * relationship stage); without it, list_businesses plus a second round trip.
 */
export async function loadBusinessList(
  client: SupabaseClient,
  orgId: string,
  filters: Omit<BusinessFilters, "cursor">,
  raw: { page?: string | string[]; size?: string; cursor?: string; view?: string },
  access: { contacts: boolean; reviews: boolean },
): Promise<BusinessList> {
  const pageSize = pageSizeFrom(raw.size);
  const page = pageNumber(raw.page);

  const wantsV2 = usesBusinessListV2(filters);
  let needsMigration = false;
  const tryPages = !raw.cursor && Date.now() - pageCallMissingAt > MISSING_RETRY_MS;
  let result = null;
  if (tryPages) {
    try {
      result = await fetchBusinessPage(client, orgId, filters, page, pageSize);
    } catch (error) {
      // Version 1 rejects the rating sort: show the list without the new options and say so.
      if (!(wantsV2 && error instanceof QueryError && error.code === "22023")) throw error;
      result = await fetchBusinessPage(client, orgId, basicFilters(filters), page, pageSize);
      needsMigration = true;
    }
    if (!result) pageCallMissingAt = Date.now();
  }
  // Version 1 ignores filters it does not know, so its rows would not be filtered by them.
  if (result && wantsV2 && result.version !== 2) needsMigration = true;
  if (result) {
    const total = result.total ?? null;
    const counted = Math.min(total ?? 0, BUSINESS_LIST_CAP);
    return {
      rows: result.rows.map(({ street, source, abn, emails, phones, reviews, stage, website_check, ...row }) => ({
        ...row,
        stage,
        websiteCheck: website_check,
        extra: { street, source, abn, emails, phones, reviews },
      })),
      total,
      totalCapped: result.total_capped ?? false,
      paging: { mode: "pages", page: result.page, pageSize: result.page_size, pageCount: Math.max(1, Math.ceil(counted / result.page_size)) },
      extrasFailed: false,
      needsMigration,
    };
  }

  // Fallback: keyset pages and a second round trip for the extra columns; no stage.
  const cursor = decodeBusinessCursor(raw.cursor);
  const list = await fetchBusinesses(client, orgId, { ...basicFilters(filters), cursor });
  let extras = new Map<string, BusinessListExtra>();
  let extrasFailed = false;
  try {
    extras = await fetchBusinessListExtras(client, orgId, list.rows, access);
  } catch {
    extrasFailed = true;
  }
  const pageNo = cursor ? page : 1;
  const nextHref = nextPageHref(
    "/businesses",
    {
      q: filters.q,
      status: filters.status,
      synthetic: filters.synthetic,
      state: filters.state,
      industry_key: filters.industry_key,
      sort: filters.sort,
      dir: filters.dir,
      view: raw.view,
    },
    list.next_cursor ? encodeBusinessCursor(list.next_cursor) : null,
    pageNo,
  );
  return {
    rows: list.rows.map((row) => ({ ...row, extra: extras.get(row.id), stage: undefined, websiteCheck: undefined })),
    total: list.total,
    totalCapped: list.total_capped ?? false,
    paging: { mode: "cursor", pageNo, pageSize: 50, nextHref },
    extrasFailed,
    needsMigration: wantsV2,
  };
}
