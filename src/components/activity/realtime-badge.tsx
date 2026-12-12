import { LoaderCircleIcon, RadioIcon, RefreshCwOffIcon } from "lucide-react";
import { StatusBadge } from "@/components/common/status-badge";
import type { RealtimeStatus } from "@/hooks/use-organisation-events";

/** Realtime connection state in words (with an icon), so a dropped connection is visible. */
export function RealtimeBadge({
  status,
  labels,
}: {
  status: RealtimeStatus;
  labels: { live: string; connecting?: string; offline: string };
}) {
  if (status === "live") {
    return (
      <StatusBadge tone="ok">
        <RadioIcon aria-hidden />
        {labels.live}
      </StatusBadge>
    );
  }
  if (status === "connecting") {
    return (
      <StatusBadge tone="neutral">
        <LoaderCircleIcon className="animate-spin" aria-hidden />
        {labels.connecting ?? "Connecting…"}
      </StatusBadge>
    );
  }
  return (
    <StatusBadge tone="warning">
      <RefreshCwOffIcon aria-hidden />
      {labels.offline}
    </StatusBadge>
  );
}
