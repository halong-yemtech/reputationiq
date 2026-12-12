import {
  ActivityIcon,
  AlertTriangleIcon,
  ArchiveXIcon,
  CableIcon,
  CheckCircle2Icon,
  CpuIcon,
  InfoIcon,
  LayersIcon,
  OctagonAlertIcon,
  SendIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { StatusBadge } from "@/components/common/status-badge";
import type { HealthSignal, SignalLevel } from "@/lib/control-centre/health";
import { cn } from "@/lib/utils";

const LEVEL_ICONS: Record<SignalLevel, LucideIcon> = {
  ok: CheckCircle2Icon,
  info: InfoIcon,
  warning: AlertTriangleIcon,
  critical: OctagonAlertIcon,
};
const LABELS: Record<SignalLevel, string> = { ok: "Healthy", info: "Note", warning: "Attention", critical: "Critical" };

/** What each signal measures; unknown signals fall back to a generic icon. */
const SIGNAL_ICONS: Record<string, LucideIcon> = {
  outbox: SendIcon,
  queue: LayersIcon,
  worker: CpuIcon,
  dead_letters: ArchiveXIcon,
  exceptions: TriangleAlertIcon,
  circuits: CableIcon,
};

const TILE_TONES: Record<SignalLevel, string> = {
  ok: "bg-brand/12 text-brand-link",
  info: "bg-info/12 text-info",
  warning: "bg-warning/12 text-warning",
  critical: "bg-destructive/12 text-destructive",
};

/** One tile per health signal: what it measures, its level in words, the figure and what it means. */
export function HealthTiles({ signals }: { signals: HealthSignal[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {signals.map((s) => {
        const LevelIcon = LEVEL_ICONS[s.level];
        const Icon = SIGNAL_ICONS[s.key] ?? ActivityIcon;
        return (
          <section
            key={s.key}
            data-level={s.level}
            aria-label={s.label}
            className={cn(
              "flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-card",
              s.level === "critical" && "border-destructive/40",
              s.level === "warning" && "border-warning/40",
            )}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", TILE_TONES[s.level])} aria-hidden>
                  <Icon className="size-4" />
                </span>
                <h3 className="truncate text-[13px] font-medium text-foreground-lighter">{s.label}</h3>
              </div>
              <StatusBadge tone={s.level}>
                <LevelIcon aria-hidden />
                {LABELS[s.level]}
              </StatusBadge>
            </div>
            <div className="space-y-1">
              <p className="text-xl font-semibold tracking-tight text-foreground tabular-nums">{s.value}</p>
              <p className="text-xs leading-relaxed text-foreground-lighter">{s.detail}</p>
            </div>
          </section>
        );
      })}
    </div>
  );
}
