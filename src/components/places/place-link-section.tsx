"use client";

import { CheckIcon, ExternalLinkIcon, MapPinIcon, SearchIcon, XIcon } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import type { PlaceLinkRow } from "@/lib/data/queries";
import { PLACE_LINK_LABELS, describeMatchChecks, mapsUrlForPlace } from "@/lib/places/labels";
import { requestPlaceLink, resolvePlaceLink } from "@/server/actions/data-sources";
import { LiveListingPanel } from "./live-listing-panel";

export function MatchChecks({ checks }: { checks: PlaceLinkRow["match_checks"] }) {
  const text = describeMatchChecks(checks);
  return text ? <span>{text}</span> : null;
}

/**
 * The business's Google link: status, the place ID (the only Google value we
 * keep), the checks behind it, and the live listing once linked.
 */
export function PlaceLinkSection({
  businessId,
  link,
  placeId,
  canManage,
  canViewLive,
}: {
  businessId: string;
  link: PlaceLinkRow | null;
  /** The stored place ID, if any (from the link or a provider listing). */
  placeId: string | null;
  canManage: boolean;
  canViewLive: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const status = link?.status ?? (placeId ? "linked" : "none");
  const shown = PLACE_LINK_LABELS[status];
  const currentPlace = link?.place_id ?? placeId;
  const mapsUrl = currentPlace ? mapsUrlForPlace(currentPlace) : null;

  const request = (relink: boolean) =>
    startTransition(async () => {
      const res = await requestPlaceLink({ businessId, relink });
      if (!res.ok) toast.error(res.error);
      else if (res.data.outcome === "queued") toast.success("Lookup queued. The result appears here shortly.");
      else toast.info(res.data.outcome === "already_queued" ? "A lookup is already running." : "This business is already linked.");
    });
  const confirm = () =>
    startTransition(async () => {
      const res = await resolvePlaceLink({ businessId, decision: "confirm" });
      if (res.ok) toast.success("Match confirmed. The place ID is now linked.");
      else toast.error(res.error);
    });

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <StatusBadge tone={shown.tone}>{shown.label}</StatusBadge>
          {link?.is_synthetic ? <StatusBadge tone="info">Synthetic</StatusBadge> : null}
        </div>
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            {status === "uncertain" ? (
              <>
                <Button size="sm" onClick={confirm} disabled={pending} loading={pending}>
                  <CheckIcon /> Confirm match
                </Button>
                <ReasonDialog
                  trigger={
                    <Button size="sm" variant="outline" disabled={pending} loading={pending}>
                      <XIcon /> Reject
                    </Button>
                  }
                  title="Reject this Google listing?"
                  description="The suggested place ID is removed from this business. You can look it up again later."
                  confirmLabel="Reject match"
                  reasonLabel="Why is it wrong?"
                  required
                  minLength={5}
                  destructive
                  onConfirm={(reason) => resolvePlaceLink({ businessId, decision: "reject", note: reason ?? "" })}
                />
              </>
            ) : status === "queued" ? null : status === "linked" ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => request(true)} disabled={pending} loading={pending} title="Search again and replace the place ID if a better match is found">
                  <SearchIcon /> Re-check
                </Button>
                <ReasonDialog
                  trigger={
                    <Button size="sm" variant="ghost" disabled={pending || !link} loading={pending}>
                      <XIcon /> Unlink
                    </Button>
                  }
                  title="Unlink this Google listing?"
                  description="The place ID is removed from this business."
                  confirmLabel="Unlink"
                  reasonLabel="Why is it wrong?"
                  required
                  minLength={5}
                  destructive
                  onConfirm={(reason) => resolvePlaceLink({ businessId, decision: "reject", note: reason ?? "" })}
                />
              </>
            ) : (
              <Button size="sm" variant="outline" onClick={() => request(false)} disabled={pending} loading={pending}>
                <SearchIcon /> {status === "none" ? "Find Google listing" : "Look up again"}
              </Button>
            )}
          </div>
        ) : null}
      </div>

      {currentPlace && (status === "linked" || status === "uncertain") ? (
        <div className="flex items-center gap-2 text-xs">
          <MapPinIcon className="size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
          <span className="truncate font-mono text-foreground-light" title={currentPlace}>
            {currentPlace}
          </span>
          {mapsUrl ? (
            <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-0.5 text-brand-link hover:underline">
              Google Maps <ExternalLinkIcon className="size-3" aria-hidden />
            </a>
          ) : null}
        </div>
      ) : null}
      {link?.match_checks || link?.note ? (
        <p className="text-xs text-foreground-lighter">
          <MatchChecks checks={link?.match_checks ?? null} /> {link?.note}
        </p>
      ) : null}
      {status === "none" ? (
        <p className="text-xs text-foreground-lighter">
          Linking finds this business&apos;s Google place ID with an ID-only search and an address check. Only the place ID is kept.
        </p>
      ) : null}

      {status === "linked" && canViewLive ? (
        <div className="border-t pt-3">
          <LiveListingPanel businessId={businessId} />
        </div>
      ) : null}
    </div>
  );
}
