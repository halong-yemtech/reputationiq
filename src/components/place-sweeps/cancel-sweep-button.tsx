"use client";

import { SquareIcon } from "lucide-react";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { fail } from "@/lib/errors/action-result";
import { cancelPlaceSweep } from "@/server/actions/place-sweeps";

export function CancelSweepButton({ runId }: { runId: string }) {
  return (
    <ReasonDialog
      trigger={
        <Button variant="outline" size="sm">
          <SquareIcon /> Cancel sweep
        </Button>
      }
      title="Cancel this sweep?"
      description="Place IDs and flags already found are kept. Boxes not yet searched are left for the next sweep."
      confirmLabel="Cancel sweep"
      required
      destructive
      onConfirm={(reason) => (reason ? cancelPlaceSweep({ runId, reason }) : Promise.resolve(fail("Give a reason.")))}
    />
  );
}
