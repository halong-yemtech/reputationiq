import { CircleAlertIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import type { DeliverabilityReport, FindingSeverity } from "@/lib/email/deliverability";
import { cn } from "@/lib/utils";

const GRADE: Record<DeliverabilityReport["grade"], { label: string; tone: Tone }> = {
  good: { label: "Reads well", tone: "ok" },
  fair: { label: "Needs work", tone: "warning" },
  poor: { label: "Likely filtered", tone: "critical" },
};

const SEVERITY: Record<FindingSeverity, { label: string; icon: typeof InfoIcon; className: string }> = {
  high: { label: "High", icon: CircleAlertIcon, className: "text-destructive" },
  medium: { label: "Medium", icon: TriangleAlertIcon, className: "text-warning" },
  low: { label: "Low", icon: InfoIcon, className: "text-foreground-lighter" },
};

/** Score, grade and findings for a template version. Advisory; works in server and client components. */
export function DeliverabilityReportView({ report, className }: { report: DeliverabilityReport; className?: string }) {
  const grade = GRADE[report.grade];
  return (
    <div className={cn("space-y-3 rounded-lg border bg-card p-4", className)}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-baseline gap-1">
          <span className="text-2xl font-semibold tabular-nums text-heading">{report.score}</span>
          <span className="text-xs text-foreground-lighter">/ 100</span>
        </div>
        <StatusBadge tone={grade.tone}>{grade.label}</StatusBadge>
        <span className="text-xs text-foreground-lighter">
          {report.stats.words} words · {report.stats.links} {report.stats.links === 1 ? "link" : "links"} · subject {report.stats.subjectLength}{" "}
          characters
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-200" aria-hidden>
        <div
          className={cn(
            "h-full rounded-full",
            report.grade === "good" ? "bg-success" : report.grade === "fair" ? "bg-warning" : "bg-destructive",
          )}
          style={{ width: `${report.score}%` }}
        />
      </div>
      {report.findings.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-foreground-light">
          <CircleCheckIcon className="size-4 text-success" aria-hidden />
          No content signals that filters penalise. Authentication, warm-up and list quality still decide placement.
        </p>
      ) : (
        <ul className="space-y-2">
          {report.findings.map((f) => {
            const s = SEVERITY[f.severity];
            const Icon = s.icon;
            return (
              <li key={f.id} className="flex gap-2.5 text-sm">
                <Icon className={cn("mt-0.5 size-4 shrink-0", s.className)} aria-hidden />
                <div className="min-w-0">
                  <div className="font-medium text-foreground">
                    {f.title} <span className="text-xs font-normal text-foreground-lighter">· {s.label}</span>
                  </div>
                  <div className="text-xs text-foreground-light">{f.detail}</div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
