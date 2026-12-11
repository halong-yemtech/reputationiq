import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchApprovedSequenceVersions, fetchSendingIdentities } from "@/lib/data/queries";
import type { CampaignFormOptions } from "@/components/outreach/campaign-form";

export async function loadCampaignFormOptions(client: SupabaseClient, orgId: string): Promise<CampaignFormOptions> {
  const [identities, versions] = await Promise.all([
    fetchSendingIdentities(client, orgId),
    fetchApprovedSequenceVersions(client, orgId),
  ]);
  return {
    identities: identities.filter((i) => i.status !== "retired").map((i) => ({ id: i.id, label: `${i.label} <${i.from_address}>`, status: i.status })),
    versions: versions.map((v) => ({ id: v.id, label: `${v.template.name} · v${v.version}`, category: v.template.category })),
  };
}
