import type { Tone } from "@/components/common/status-badge";
import type { PlaceLinkRow, PlaceLinkStatus } from "@/lib/data/queries";

/** Words and tones for a business's Google link status (shared by server and client views). */
export const PLACE_LINK_LABELS: Record<PlaceLinkStatus | "none", { label: string; tone: Tone }> = {
  none: { label: "Not linked", tone: "neutral" },
  queued: { label: "Looking up", tone: "info" },
  linked: { label: "Linked", tone: "ok" },
  uncertain: { label: "Needs a decision", tone: "warning" },
  no_match: { label: "No listing found", tone: "neutral" },
  failed: { label: "Lookup failed", tone: "critical" },
  rejected: { label: "Rejected", tone: "neutral" },
};

const DISTANCE: Record<string, string> = { under_100m: "within 100 m", under_500m: "100–500 m away", over_500m: "over 500 m away" };

/** Google's documented link format for a place ID (Maps URLs). Real IDs only. */
export function mapsUrlForPlace(placeId: string): string | null {
  if (placeId.startsWith("synplace_")) return null;
  return `https://www.google.com/maps/search/?api=1&query=Google&query_place_id=${encodeURIComponent(placeId)}`;
}

/** The address checks behind a link, in words ("Candidate 1: same postcode, different street."). */
export function describeMatchChecks(checks: PlaceLinkRow["match_checks"]): string | null {
  if (!checks) return null;
  if (checks.verdict === "existing") return "Already known from a provider listing.";
  if (checks.verdict === "no_candidates") return "The search returned no candidates.";
  const parts: string[] = [];
  const yesNo = (v: boolean | undefined, what: string) => {
    if (v !== undefined) parts.push(`${v ? "same" : "different"} ${what}`);
  };
  yesNo(checks.same_postcode, "postcode");
  yesNo(checks.same_street_number, "street number");
  yesNo(checks.same_street, "street");
  if (checks.distance_band) parts.push(DISTANCE[checks.distance_band] ?? checks.distance_band);
  if (parts.length === 0) return null;
  return `${checks.candidate ? `Candidate ${checks.candidate}: ` : ""}${parts.join(", ")}.`;
}
