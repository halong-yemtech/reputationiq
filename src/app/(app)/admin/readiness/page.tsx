import {
  BlocksIcon,
  BriefcaseIcon,
  CircleCheckBigIcon,
  CircleXIcon,
  ClipboardCheckIcon,
  ClipboardListIcon,
  FlaskConicalIcon,
  KeyRoundIcon,
  MailIcon,
  ServerIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { fetchReadiness, type ReadinessCheck } from "@/lib/data/queries";
import { liveSideEffectsFlag, missingServerConfiguration } from "@/lib/env/server";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Go-live Readiness" };

const STATUS: Record<ReadinessCheck["status"], { tone: Tone; label: string; icon: LucideIcon; iconClass: string }> = {
  pass: { tone: "ok", label: "Ready", icon: CircleCheckBigIcon, iconClass: "bg-brand/12 text-brand-link" },
  warn: { tone: "warning", label: "Review", icon: TriangleAlertIcon, iconClass: "bg-warning/12 text-warning" },
  fail: { tone: "critical", label: "Blocking", icon: CircleXIcon, iconClass: "bg-destructive/12 text-destructive" },
};

const AREA_ICONS: Record<string, LucideIcon> = {
  Deployment: ServerIcon,
  Access: KeyRoundIcon,
  Commercial: BriefcaseIcon,
  Email: MailIcon,
  Integrations: BlocksIcon,
  Safety: ShieldCheckIcon,
};

/** Checks that only the server environment can answer; the database never sees these values. */
function deploymentChecks(): ReadinessCheck[] {
  const missing = missingServerConfiguration();
  const live = liveSideEffectsFlag();
  return [
    {
      key: "server_configuration",
      area: "Deployment",
      label: "Server configuration",
      status: missing.length === 0 ? "pass" : "fail",
      detail: missing.length === 0 ? "Every required server variable is present." : `Missing or invalid: ${missing.join(", ")}.`,
    },
    {
      key: "live_side_effects",
      area: "Deployment",
      label: "Live side effects",
      status: live ? "warn" : "pass",
      detail: live
        ? "The deployment allows live side effects. They are used only once execution mode is switched to live."
        : "Disabled for this deployment: nothing is sent or charged, whatever the execution mode.",
    },
  ];
}

const n = (v: number) => v.toLocaleString("en-AU");

export default async function ReadinessPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "organisation.manage")) return <AccessDenied permission="organisation.manage" />;
  const readiness = await fetchReadiness(await createClient(), org.organisation_id);
  const checks = [...deploymentChecks(), ...readiness.checks];
  const blocking = checks.filter((c) => c.status === "fail").length;
  const review = checks.filter((c) => c.status === "warn").length;
  const ready = checks.length - blocking - review;
  const areas = [...new Set(checks.map((c) => c.area))];

  return (
    <>
      <PageHeader
        title="Go-live Readiness"
        description="What must be true before the system leaves simulation. Checks are read-only; switching to live is a separate, approved step."
        meta={
          <>
            {readiness.execution_mode === "live" ? (
              <StatusBadge tone="critical">
                <ZapIcon aria-hidden />
                Live mode
              </StatusBadge>
            ) : (
              <StatusBadge tone="info">
                <FlaskConicalIcon aria-hidden />
                Simulation mode
              </StatusBadge>
            )}
            <span className="text-xs text-foreground-lighter">
              Checked <DateTime value={readiness.checked_at} relative={false} />
            </span>
          </>
        }
      >
        <StatCardGrid>
          <StatCard label="Checks" value={n(checks.length)} icon={ClipboardListIcon} hint={`Across ${n(areas.length)} areas`} />
          <StatCard label="Ready" value={n(ready)} icon={CircleCheckBigIcon} tone="brand" hint="Passing now" />
          <StatCard
            label="Needs review"
            value={n(review)}
            icon={TriangleAlertIcon}
            tone={review > 0 ? "warning" : "default"}
            hint="Not blocking, but check before go-live"
          />
          <StatCard
            label="Blocking"
            value={n(blocking)}
            icon={CircleXIcon}
            tone={blocking > 0 ? "critical" : "default"}
            hint={blocking > 0 ? "Must be resolved first" : "Nothing blocks go-live approval"}
          />
        </StatCardGrid>
      </PageHeader>
      {blocking > 0 ? (
        <Alert variant="destructive">
          <CircleXIcon />
          <AlertTitle>
            {blocking} blocking {blocking === 1 ? "item" : "items"}
          </AlertTitle>
          <AlertDescription>Resolve every blocking item before asking for go-live approval. See docs/PRODUCTION_READINESS.md.</AlertDescription>
        </Alert>
      ) : (
        <Alert>
          <CircleCheckBigIcon />
          <AlertTitle>No blocking items</AlertTitle>
          <AlertDescription>
            {review > 0 ? `${review} ${review === 1 ? "item needs" : "items need"} review. ` : ""}Go-live still needs the approval in
            docs/PRODUCTION_READINESS.md.
          </AlertDescription>
        </Alert>
      )}


      <div className="grid gap-4 lg:grid-cols-2 lg:gap-6">
        {areas.map((area) => {
          const inArea = checks.filter((c) => c.area === area);
          const areaBlocking = inArea.filter((c) => c.status === "fail").length;
          const areaReview = inArea.filter((c) => c.status === "warn").length;
          return (
            <SectionCard
              key={area}
              title={area}
              icon={AREA_ICONS[area] ?? ClipboardCheckIcon}
              description={area === "Deployment" ? "Values are never displayed, only whether they are present." : undefined}
              actions={
                areaBlocking > 0 ? (
                  <StatusBadge tone="critical">{areaBlocking} blocking</StatusBadge>
                ) : areaReview > 0 ? (
                  <StatusBadge tone="warning">{areaReview} to review</StatusBadge>
                ) : (
                  <StatusBadge tone="ok">All ready</StatusBadge>
                )
              }
              contentClassName="space-y-2"
            >
              <ul className="space-y-2">
                {inArea.map((c) => {
                  const s = STATUS[c.status];
                  const Icon = s.icon;
                  return (
                    <li
                      key={c.key}
                      className={cn(
                        "flex items-start gap-3 rounded-lg border p-3",
                        c.status === "fail" && "border-destructive/40",
                        c.status === "warn" && "border-warning/40",
                      )}
                    >
                      <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg", s.iconClass)} aria-hidden>
                        <Icon className="size-4" />
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-medium text-foreground">{c.label}</span>
                          <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
                        </div>
                        <p className="text-[13px] leading-relaxed text-foreground-lighter">{c.detail}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </SectionCard>
          );
        })}
      </div>
    </>
  );
}
