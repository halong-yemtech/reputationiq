"use client";

import { RadioIcon } from "lucide-react";
import { badgeVariants } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ExecutionDecision } from "@/lib/safety/live-mode";
import { cn } from "@/lib/utils";

const LIVE_DETAIL = "Automations may contact real businesses, call paid providers and send email.";

/**
 * Top-bar statement that real-world side effects are possible. Simulation is
 * the default and shows nothing; live mode shows a badge whose full
 * explanation is in the tooltip and, for screen readers, in the label.
 */
export function ExecutionModeIndicator({ decision }: { decision: ExecutionDecision }) {
  if (decision.mode !== "live") return null;
  const detail = `${LIVE_DETAIL} ${decision.reason}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className={cn(badgeVariants({ variant: "destructive" }), "cursor-default")}>
          <RadioIcon aria-hidden />
          Live
          <span className="sr-only">
            {" "}
            mode. {detail}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start">
        {detail}
      </TooltipContent>
    </Tooltip>
  );
}

/** Live mode is rare and consequential, so it also gets a full-width bar. */
export function LiveModeBar({ decision }: { decision: ExecutionDecision }) {
  if (decision.mode !== "live") return null;
  return (
    <div role="alert" className="flex items-center justify-center gap-2 bg-destructive px-4 py-1 text-xs font-medium text-white">
      <RadioIcon className="size-3.5" aria-hidden /> LIVE MODE: automations may contact real businesses.
    </div>
  );
}
