"use client";

import { SquareIcon } from "lucide-react";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { fail } from "@/lib/errors/action-result";
import { cancelMarketMapRun } from "@/server/actions/market-map";

export function CancelRunButton({ runId }: { runId: string }) {
  return (
    <ReasonDialog
      trigger={
        <Button variant="outline" size="sm">
          <SquareIcon /> Cancel run
        </Button>
      }
      title="Cancel this market map run?"
      description="Counts already fetched are kept. Cells not yet counted stay empty until the next run."
      confirmLabel="Cancel run"
      required
      destructive
      onConfirm={(reason) => (reason ? cancelMarketMapRun({ runId, reason }) : Promise.resolve(fail("Give a reason.")))}
    />
  );
}
