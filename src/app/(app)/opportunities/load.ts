import "server-only";
import {
  decodeOpportunityCursor,
  encodeOpportunityCursor,
  fetchOpportunities,
  fetchProfileNames,
  type OpportunityFilters,
} from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { opportunityFiltersSchema } from "@/lib/validation/schemas";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const ANY = "any";
const KEYS = ["status", "compliance", "sort", "state", "industry_key", "owner", "synthetic"] as const;

/** Shared by /opportunities and /leads: URL filters -> list, owner names and paging links. */
export async function loadOpportunityList(
  orgId: string,
  path: string,
  raw: Record<string, string | string[] | undefined>,
  view: "opportunities" | "leads",
) {
  const pick = (key: string) => {
    const v = first(raw[key])?.trim();
    return v && v !== ANY ? v : undefined;
  };
  const parsed = opportunityFiltersSchema.parse(Object.fromEntries([...KEYS, "cursor"].map((k) => [k, pick(k)])));
  const filters: OpportunityFilters = {
    view,
    status: view === "leads" ? undefined : parsed.status,
    compliance: view === "leads" ? undefined : parsed.compliance,
    sort: parsed.sort ?? (view === "leads" ? "due" : "score"),
    state: parsed.state,
    industry_key: parsed.industry_key,
    owner: parsed.owner,
    synthetic: parsed.synthetic,
    cursor: decodeOpportunityCursor(parsed.cursor),
  };
  const client = await createClient();
  const page = await fetchOpportunities(client, orgId, filters);
  const ownerNames = await fetchProfileNames(client, page.rows.flatMap((r) => (r.owner_id ? [r.owner_id] : [])));
  const href = (cursor?: string) => {
    const params = new URLSearchParams();
    for (const key of KEYS) {
      const value = parsed[key];
      if (value) params.set(key, value);
    }
    if (cursor) params.set("cursor", cursor);
    const s = params.toString();
    return s ? `${path}?${s}` : path;
  };
  return {
    filters,
    page,
    ownerNames,
    firstHref: filters.cursor ? href() : null,
    nextHref: page.next_cursor ? href(encodeOpportunityCursor(page.next_cursor)) : null,
  };
}
