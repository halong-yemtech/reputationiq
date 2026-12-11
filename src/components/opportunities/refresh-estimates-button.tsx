"use client";

import { RefreshCwIcon } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { requestStatisticsRefresh } from "@/server/actions/opportunities";

/** Asks the worker to recompute estimates now instead of at the next hourly refresh. */
export function RefreshEstimatesButton({ organisationId }: { organisationId: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await requestStatisticsRefresh({ organisationId });
          if (result.ok) toast.success("Refresh queued. Estimates update when the worker has run.");
          else toast.error(result.error);
        })
      }
    >
      <RefreshCwIcon /> {pending ? "Queuing…" : "Refresh estimates"}
    </Button>
  );
}
