import "server-only";
import {
  decodeOpportunityCursor,
  fetchOpportunities,
  fetchProfileNames,
  type OpportunityFilters,
} from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { opportunityFiltersSchema } from "@/lib/validation/schemas";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const ANY = "any";
const KEYS = ["status", "compliance", "sort", "state", "industry_key", "owner", "synthetic"] as const;

/** Shared by /opportunities and /leads: URL filters -> list and owner names (paging links: opportunityPaging). */
export async function loadOpportunityList(
  orgId: string,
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
  return { filters, page, ownerNames };
}
