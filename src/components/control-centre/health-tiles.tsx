import { AlertTriangleIcon, CheckCircle2Icon, InfoIcon, OctagonAlertIcon } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { HealthSignal, SignalLevel } from "@/lib/control-centre/health";
import { StatusBadge } from "@/components/common/status-badge";

const ICONS: Record<SignalLevel, typeof InfoIcon> = {
  ok: CheckCircle2Icon,
  info: InfoIcon,
  warning: AlertTriangleIcon,
  critical: OctagonAlertIcon,
};
const LABELS: Record<SignalLevel, string> = { ok: "Healthy", info: "Note", warning: "Attention", critical: "Critical" };

export function HealthTiles({ signals }: { signals: HealthSignal[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {signals.map((s) => {
        const Icon = ICONS[s.level];
        return (
          <Card key={s.key} size="sm" data-level={s.level}>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <CardTitle className="text-sm font-medium">{s.label}</CardTitle>
              <StatusBadge tone={s.level}>
                <Icon className="size-3" aria-hidden />
                {LABELS[s.level]}
              </StatusBadge>
            </CardHeader>
            <CardContent className="space-y-1">
              <p className="text-xl font-semibold tabular-nums">{s.value}</p>
              <p className="text-xs text-muted-foreground">{s.detail}</p>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
