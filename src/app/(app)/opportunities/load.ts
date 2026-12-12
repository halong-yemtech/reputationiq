import "server-only";
import {
  decodeOpportunityCursor,
  fetchOpportunities,
  fetchStaffNames,
  type OpportunityFilters,
} from "@/lib/data/queries";
import { preloadListStatistics } from "@/components/common/list-statistics";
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
  const statFilters = {
    view: filters.view,
    status: filters.status,
    compliance: filters.compliance,
    state: filters.state,
    industry_key: filters.industry_key,
    owner: filters.owner,
    synthetic: filters.synthetic,
  };
  // Statistics, the list and owner names load together, not one after another.
  preloadListStatistics("opportunities", orgId, statFilters);
  const client = await createClient();
  const [page, ownerNames] = await Promise.all([
    fetchOpportunities(client, orgId, filters),
    fetchStaffNames(client).catch(() => new Map<string, string>()),
  ]);
  return { filters, statFilters, page, ownerNames };
}
