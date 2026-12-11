import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchProviderCapabilities, fetchProviderConfigs, type ProviderConfigRow } from "@/lib/data/queries";

/** Providers for the campaign form, with each one's cost per search page (for the cost ceiling). */
export async function campaignFormData(
  supabase: SupabaseClient,
  organisationId: string,
): Promise<{ providers: ProviderConfigRow[]; searchCostMicros: Record<string, number> }> {
  const providers = await fetchProviderConfigs(supabase, organisationId);
  const capabilities = await Promise.all(providers.map((p) => fetchProviderCapabilities(supabase, p.id)));
  const searchCostMicros: Record<string, number> = {};
  providers.forEach((p, i) => {
    const search = capabilities[i]?.find((c) => c.capability === "search_businesses" && c.is_enabled);
    if (search) searchCostMicros[p.id] = search.cost_micros_per_request;
  });
  return { providers, searchCostMicros };
}
