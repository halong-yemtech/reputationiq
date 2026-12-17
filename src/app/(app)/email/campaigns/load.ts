import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchApprovedSequenceVersions, fetchSendingIdentities } from "@/lib/data/queries";
import type { CampaignFormOptions } from "@/components/outreach/campaign-form";
import type { ProgrammeFormOptions } from "@/components/outreach/programme-form";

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

/** A programme names a template (initial outreach, with an approved version) and follows its newest approved version. */
export async function loadProgrammeFormOptions(client: SupabaseClient, orgId: string): Promise<ProgrammeFormOptions> {
  const [identities, versions] = await Promise.all([
    fetchSendingIdentities(client, orgId),
    fetchApprovedSequenceVersions(client, orgId),
  ]);
  const templates = new Map<string, { id: string; name: string; latestVersion: number }>();
  for (const v of versions) {
    if (v.template.category !== "initial_outreach") continue;
    const seen = templates.get(v.template.id);
    if (!seen || v.version > seen.latestVersion) templates.set(v.template.id, { id: v.template.id, name: v.template.name, latestVersion: v.version });
  }
  return {
    identities: identities.filter((i) => i.status !== "retired").map((i) => ({ id: i.id, label: `${i.label} <${i.from_address}>`, status: i.status })),
    templates: [...templates.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}
