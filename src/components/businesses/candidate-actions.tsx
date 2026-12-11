"use client";

import { GitMergeIcon, SplitIcon } from "lucide-react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { resolveMatchCandidate } from "@/server/actions/businesses";

/**
 * Decide a possible duplicate pair. Merging keeps the earlier record and moves
 * the other's identifiers, locations and snapshots onto it; the merge history
 * is append-only. "Different businesses" stops the pair being suggested again.
 */
export function CandidateActions({
  candidateId,
  keepName,
  mergeName,
}: {
  candidateId: string;
  keepName: string;
  mergeName: string;
}) {
  const decide = (decision: "merge" | "distinct") => async (note: string | undefined) => {
    const result = await resolveMatchCandidate({ candidateId, decision, note });
    if (result.ok) toast.success(decision === "merge" ? "Records merged." : "Marked as different businesses.");
    return result;
  };
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <ReasonDialog
        trigger={
          <Button size="sm" variant="outline">
            <GitMergeIcon /> Merge
          </Button>
        }
        title="Merge these records?"
        description={`“${mergeName}” is folded into “${keepName}”. Its identifiers, locations and snapshots move across, and the merge is recorded permanently.`}
        confirmLabel="Merge"
        reasonLabel="Note"
        required={false}
        onConfirm={decide("merge")}
      />
      <ReasonDialog
        trigger={
          <Button size="sm" variant="outline">
            <SplitIcon /> Different
          </Button>
        }
        title="Mark as different businesses?"
        description="The pair will not be suggested again. Say what tells them apart so the decision can be audited."
        confirmLabel="Mark as different"
        reasonLabel="Why they differ"
        required
        onConfirm={decide("distinct")}
      />
    </div>
  );
}
