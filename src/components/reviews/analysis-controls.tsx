"use client";

import { FileSearchIcon, RefreshCwIcon } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { requestReviewAnalysis } from "@/server/actions/reviews";

const OUTCOME_MESSAGES = {
  queued: "Review analysis queued. Results appear here as the worker finishes.",
  already_running: "An analysis for this business is already running.",
  fresh: "The stored reviews are still fresh, so nothing was fetched or charged.",
} as const;

/** Queue a review retrieval and assessment for one business (reviews.analyse). */
export function AnalyseReviewsButton({ businessId, hasData }: { businessId: string; hasData: boolean }) {
  const [pending, startTransition] = useTransition();
  const run = (ignoreFreshness: boolean) =>
    startTransition(async () => {
      const result = await requestReviewAnalysis({ businessId, ignoreFreshness });
      if (result.ok) toast.success(OUTCOME_MESSAGES[result.data.outcome] ?? "Done.");
      else toast.error(result.error);
    });
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" disabled={pending} loading={pending} onClick={() => run(false)}>
        <FileSearchIcon /> {pending ? "Queuing…" : hasData ? "Analyse again if stale" : "Analyse reviews"}
      </Button>
      {hasData ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={pending} loading={pending}
          onClick={() => run(true)}
          title="Fetches again even if the stored reviews are fresh. This is a paid provider call outside simulation."
        >
          <RefreshCwIcon /> Re-fetch now
        </Button>
      ) : null}
    </div>
  );
}
