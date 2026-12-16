import {
  CalendarClockIcon,
  CircleCheckIcon,
  CircleXIcon,
  GaugeIcon,
  GlobeLockIcon,
  ListChecksIcon,
  MailCheckIcon,
  ShieldCheckIcon,
  TimerIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus, type Tone } from "@/components/common/status-badge";
import { DeliverabilitySettingsDialog, DnsCheckButton } from "@/components/outreach/deliverability-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchDeliverability, type DeliverabilityIdentity, type IdentityReputation } from "@/lib/data/queries";
import { DNS_CHECK_LABELS, type DnsCheckKey } from "@/lib/email/dns-check";
import { WARMUP_DAYS, WARMUP_SCHEDULE } from "@/lib/email/warmup";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Deliverability" };

const n = (v: number) => v.toLocaleString("en-AU");
const pct = (num: number, den: number) => (den === 0 ? "—" : `${((num / den) * 100).toFixed(num / den < 0.1 ? 2 : 1)}%`);
const DNS_KEYS: DnsCheckKey[] = ["spf", "dkim", "dmarc", "mx", "return_path"];

type Health = { tone: Tone; label: string; detail: string };

/** Where the 7-day rates sit against the suspension limits (warnings at half). */
function health(rep: IdentityReputation, t: { bounce_suspend_bp: number; complaint_suspend_bp: number; min_sample: number }): Health {
  if (rep.sent === 0) return { tone: "neutral", label: "No recent mail", detail: "Nothing sent in the last 7 days." };
  const bounceBp = (rep.hard_bounced * 10000) / rep.sent;
  const complaintBp = (rep.complained * 10000) / rep.sent;
  const enough = rep.sent >= t.min_sample;
  if (rep.complained >= 3 || (enough && (bounceBp >= t.bounce_suspend_bp || complaintBp >= t.complaint_suspend_bp))) {
    return { tone: "critical", label: "Over the limit", detail: "A real identity at these rates is suspended automatically." };
  }
  if (enough && (bounceBp * 2 >= t.bounce_suspend_bp || complaintBp * 2 >= t.complaint_suspend_bp)) {
    return { tone: "warning", label: "At risk", detail: "Over half a suspension limit. Check the list and the template." };
  }
  if (!enough) return { tone: "info", label: "Too few to judge", detail: `Rates count once ${t.min_sample} emails are sent in 7 days.` };
  return { tone: "ok", label: "Healthy", detail: "Bounces and complaints well inside the limits." };
}

function dnsTone(identity: DeliverabilityIdentity, key: DnsCheckKey): { tone: Tone; label: string } {
  const result = identity.dns_results?.find((r) => r.key === key);
  if (!identity.dns_checked_at || !result) return { tone: "neutral", label: "Not checked" };
  return result.status === "pass"
    ? { tone: "ok", label: "Pass" }
    : result.status === "warn"
      ? { tone: "warning", label: "Warning" }
      : { tone: "critical", label: "Fail" };
}

function Meter({ value, max, tone }: { value: number; max: number; tone: "ok" | "warning" | "critical" }) {
  const width = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-surface-200" aria-hidden>
      <div
        className={cn("h-full rounded-full", tone === "ok" ? "bg-success" : tone === "warning" ? "bg-warning" : "bg-destructive")}
        style={{ width: `${width}%` }}
      />
    </div>
  );
}

function RateRow({ label, count, sent, limitBp }: { label: string; count: number; sent: number; limitBp: number }) {
  const bp = sent > 0 ? (count * 10000) / sent : 0;
  const tone = bp >= limitBp ? "critical" : bp * 2 >= limitBp ? "warning" : "ok";
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-foreground-light">{label}</span>
        <span className="tabular-nums text-foreground">
          {pct(count, sent)} <span className="text-foreground-lighter">({n(count)} of {n(sent)}; limit {(limitBp / 100).toFixed(limitBp < 100 ? 1 : 0)}%)</span>
        </span>
      </div>
      <Meter value={bp} max={limitBp} tone={tone} />
    </div>
  );
}

function IdentityCard({
  identity: s,
  thresholds,
  canManage,
}: {
  identity: DeliverabilityIdentity;
  thresholds: { bounce_suspend_bp: number; complaint_suspend_bp: number; min_sample: number };
  canManage: boolean;
}) {
  const h = health(s.week, thresholds);
  const warming = !s.is_synthetic && s.warmup_enabled && (s.warmup_day === null || s.warmup_day <= WARMUP_DAYS);
  const dnsPassing = s.spf_verified && s.dkim_verified && s.dmarc_verified;
  return (
    <SectionCard
      title={s.label}
      icon={MailCheckIcon}
      description={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-xs">{s.from_address}</span>
          <span aria-hidden>·</span>
          <span>{s.provider_key === "mailersend" ? "MailerSend" : humanise(s.provider_key)}</span>
          {s.is_synthetic ? <Badge variant="outline">Simulated</Badge> : null}
        </span>
      }
      actions={
        canManage && s.status !== "retired" ? (
          <>
            <DnsCheckButton identityId={s.id} />
            <DeliverabilitySettingsDialog identity={s} />
          </>
        ) : null
      }
    >
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Status and reputation */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={toneForStatus(s.status)}>{humanise(s.status)}</StatusBadge>
            <StatusBadge tone={h.tone}>{h.label}</StatusBadge>
          </div>
          {s.status_reason ? <p className="text-xs text-foreground-light">{s.status_reason}</p> : null}
          <p className="text-xs text-foreground-lighter">{h.detail}</p>
          <RateRow label="Hard bounces, 7 days" count={s.week.hard_bounced} sent={s.week.sent} limitBp={thresholds.bounce_suspend_bp} />
          <RateRow label="Spam complaints, 7 days" count={s.week.complained} sent={s.week.sent} limitBp={thresholds.complaint_suspend_bp} />
          <div className="grid grid-cols-3 gap-2 pt-1 text-center">
            {[
              ["Sent 30d", s.month.sent],
              ["Delivered", s.month.delivered],
              ["Soft bounces", s.month.soft_bounced],
            ].map(([label, value]) => (
              <div key={label as string} className="rounded-md bg-surface-100 px-2 py-1.5">
                <div className="text-sm font-semibold tabular-nums text-heading">{n(value as number)}</div>
                <div className="text-[11px] text-foreground-lighter">{label}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Volume, warm-up and pacing */}
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="flex items-baseline justify-between text-xs">
              <span className="text-foreground-light">Sent today</span>
              <span className="tabular-nums text-foreground">
                {n(s.sent_today)} of {n(s.today_cap)}
                {s.today_cap < s.daily_limit ? <span className="text-foreground-lighter"> (limit {n(s.daily_limit)})</span> : null}
              </span>
            </div>
            <Meter value={s.sent_today} max={s.today_cap} tone={s.sent_today >= s.today_cap ? "warning" : "ok"} />
          </div>
          {s.is_synthetic ? (
            <p className="text-xs text-foreground-lighter">Simulated: warm-up and pacing are not applied, so test runs stay fast.</p>
          ) : warming ? (
            <div className="rounded-lg border bg-surface-100 p-3 text-xs">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <CalendarClockIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                {s.warmup_day === null ? "Warm-up starts with the first email" : `Warm-up day ${s.warmup_day} of ${WARMUP_DAYS}`}
              </div>
              <div className="mt-2 flex gap-0.5" aria-label="Warm-up progress">
                {WARMUP_SCHEDULE.map((step) => {
                  const day = s.warmup_day ?? 0;
                  const state = day > step.toDay ? "done" : day >= step.fromDay ? "now" : "next";
                  return (
                    <div key={step.fromDay} className="flex-1" title={`Days ${step.fromDay}–${step.toDay}: ${step.cap} a day`}>
                      <div
                        className={cn(
                          "h-1.5 rounded-full",
                          state === "done" ? "bg-success" : state === "now" ? "bg-brand-button" : "bg-surface-200",
                        )}
                      />
                      <div className="mt-1 text-center text-[10px] tabular-nums text-foreground-lighter">{step.cap}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className="text-xs text-foreground-lighter">
              {s.warmup_enabled ? "Warm-up complete: the daily limit applies." : "Warm-up is off for this identity."}
            </p>
          )}
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
            <dt className="text-foreground-lighter">Gap between emails</dt>
            <dd className="text-right tabular-nums text-foreground">{s.is_synthetic ? "—" : `${s.min_gap_seconds}s + jitter`}</dd>
            <dt className="text-foreground-lighter">Per minute</dt>
            <dd className="text-right tabular-nums text-foreground">{s.per_minute_limit}</dd>
            <dt className="text-foreground-lighter">Per receiving domain</dt>
            <dd className="text-right tabular-nums text-foreground">{s.is_synthetic ? "—" : `${s.per_domain_hourly_limit} an hour`}</dd>
            <dt className="text-foreground-lighter">Queued</dt>
            <dd className="text-right tabular-nums text-foreground">{n(s.queued)}</dd>
            <dt className="text-foreground-lighter">Last sent</dt>
            <dd className="text-right text-foreground">
              <DateTime value={s.last_sent_at} />
            </dd>
          </dl>
        </div>

        {/* DNS */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-foreground-light">
              DNS for <span className="font-mono">{s.from_domain}</span>
            </span>
            <span className="text-foreground-lighter">
              {s.dns_checked_at ? (
                <>
                  checked <DateTime value={s.dns_checked_at} />
                </>
              ) : (
                "never checked"
              )}
            </span>
          </div>
          <ul className="divide-y rounded-lg border">
            {DNS_KEYS.map((key) => {
              const t = dnsTone(s, key);
              const result = s.dns_results?.find((r) => r.key === key);
              return (
                <li key={key} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground">{DNS_CHECK_LABELS[key]}</span>
                    <StatusBadge tone={t.tone}>{t.label}</StatusBadge>
                  </div>
                  {result ? <p className="mt-1 text-[11px] text-foreground-lighter">{result.detail}</p> : null}
                </li>
              );
            })}
          </ul>
          {!s.is_synthetic && s.status === "pending_verification" ? (
            <p className="flex items-start gap-1.5 text-xs text-foreground-light">
              {dnsPassing ? (
                <CircleCheckIcon className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden />
              ) : (
                <CircleXIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
              )}
              {dnsPassing
                ? "SPF, DKIM and DMARC pass: the identity can be approved under Admin, Email."
                : "Approval needs SPF, DKIM and DMARC to pass."}
            </p>
          ) : null}
        </div>
      </div>
    </SectionCard>
  );
}

export default async function DeliverabilityPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.read")) return <AccessDenied permission="campaigns.read" />;
  const d = await fetchDeliverability(await createClient(), org.organisation_id);
  const canManage = can(org, "email.settings");
  const active = d.identities.filter((s) => s.status !== "retired");
  const week = active.reduce(
    (t, s) => ({ sent: t.sent + s.week.sent, bounced: t.bounced + s.week.hard_bounced, complained: t.complained + s.week.complained }),
    { sent: 0, bounced: 0, complained: 0 },
  );
  const sentToday = active.reduce((t, s) => t + s.sent_today, 0);
  const capToday = active.filter((s) => s.status === "approved").reduce((t, s) => t + s.today_cap, 0);
  const real = active.filter((s) => !s.is_synthetic);
  const dnsReady = real.filter((s) => s.spf_verified && s.dkim_verified && s.dmarc_verified).length;
  const suppressed = Object.values(d.suppressions_30d).reduce((a, b) => a + b, 0);
  const sample = real[0]?.from_domain ?? "your-domain.com.au";
  const replySample = real[0]?.reply_domain ?? `reply.${sample}`;

  return (
    <>
      <PageHeader
        title="Deliverability"
        icon={ShieldCheckIcon}
        description="Keeps outreach out of spam folders: authenticated domains, a gradual warm-up, even pacing, clean copy and automatic suspension when bounces or complaints climb."
        actions={
          <Button asChild variant="outline">
            <Link href="/email/delivery">Delivery report</Link>
          </Button>
        }
      >
        <StatCardGrid>
          <StatCard label="Sent today" value={n(sentToday)} hint={`of ${n(capToday)} allowed across approved identities`} icon={GaugeIcon} />
          <StatCard
            label="Hard bounces, 7 days"
            value={pct(week.bounced, week.sent)}
            hint={`${n(week.bounced)} of ${n(week.sent)}; suspend at ${(d.thresholds.bounce_suspend_bp / 100).toFixed(0)}%`}
            icon={TriangleAlertIcon}
            tone={week.sent > 0 && week.bounced * 20000 >= d.thresholds.bounce_suspend_bp * week.sent ? "warning" : "default"}
          />
          <StatCard
            label="Complaints, 7 days"
            value={pct(week.complained, week.sent)}
            hint={`${n(week.complained)} of ${n(week.sent)}; suspend at ${(d.thresholds.complaint_suspend_bp / 100).toFixed(1)}%`}
            icon={TriangleAlertIcon}
            tone={week.sent > 0 && week.complained * 20000 >= d.thresholds.complaint_suspend_bp * week.sent ? "warning" : "default"}
          />
          <StatCard
            label="Real domains authenticated"
            value={real.length === 0 ? "—" : `${dnsReady} of ${real.length}`}
            hint={real.length === 0 ? "No MailerSend identity yet" : "SPF, DKIM and DMARC passing"}
            icon={GlobeLockIcon}
          />
        </StatCardGrid>
      </PageHeader>

      <SectionHeading title="Sending identities" description="Health over the last 7 days, today's volume and the latest DNS check." />
      {d.identities.length === 0 ? (
        <EmptyState
          icon={MailCheckIcon}
          title="No sending identities"
          description="Create one under Admin, Email. Choose MailerSend for the real domain; simulated identities use reserved example domains."
        />
      ) : (
        <div className="space-y-4">
          {d.identities.map((s) => (
            <IdentityCard key={s.id} identity={s} thresholds={d.thresholds} canManage={canManage} />
          ))}
        </div>
      )}

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <SectionCard
          title="DNS records for MailerSend"
          icon={GlobeLockIcon}
          description="Add these at the domain's DNS host, then run Check DNS. MailerSend's domain page shows the exact SPF and DKIM values for your account."
          contentClassName="space-y-2 text-xs"
        >
          {[
            ["TXT", sample, "v=spf1 include:_spf.mailersend.net ~all", "One SPF record only: merge with any existing one."],
            ["CNAME", `ms1._domainkey.${sample}`, "(value from MailerSend)", "DKIM: MailerSend issues two CNAME records; add both."],
            ["CNAME", `mta.${sample}`, "mailersend.net", "Custom return path, so SPF aligns with your domain."],
            ["TXT", `_dmarc.${sample}`, `v=DMARC1; p=none; rua=mailto:dmarc@${sample}`, "Start at p=none; move to quarantine after 2–4 clean weeks."],
            ["MX", replySample, "10 inbound.mailersend.net", "Replies to reply+…@ reach MailerSend's inbound route and then the CRM."],
          ].map(([type, host, value, note]) => (
            <div key={`${type}${host}`} className="rounded-lg border p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono">
                  {type}
                </Badge>
                <span className="break-all font-mono text-foreground">{host}</span>
              </div>
              <div className="mt-1 break-all font-mono text-foreground-light">{value}</div>
              <div className="mt-1 text-foreground-lighter">{note}</div>
            </div>
          ))}
        </SectionCard>

        <SectionCard title="How the system protects the domain" icon={ListChecksIcon} contentClassName="space-y-3 text-sm">
          {[
            [CalendarClockIcon, "Warm-up", `A new real identity starts at 20 emails a day and reaches its daily limit after ${WARMUP_DAYS} days.`],
            [TimerIcon, "Even pacing", "A gap of about 90 seconds between emails, with jitter, inside the recipient's business hours; at most 20 an hour to one receiving domain."],
            [ShieldCheckIcon, "Automatic suspension", `Hard bounces over ${(d.thresholds.bounce_suspend_bp / 100).toFixed(0)}% or complaints over ${(d.thresholds.complaint_suspend_bp / 100).toFixed(1)}% in 7 days suspend the identity and pause its campaigns. Traffic is never moved to another domain.`],
            [MailCheckIcon, "Clean list", `Consent is checked before every email; bounces, complaints and unsubscribes are suppressed at once (${n(suppressed)} in 30 days).`],
            [ListChecksIcon, "Clean copy", "Every template shows a deliverability score: subject, length, links, images, promotional phrasing and personalisation."],
          ].map(([Icon, title, text]) => {
            const I = Icon as typeof MailCheckIcon;
            return (
              <div key={title as string} className="flex gap-3">
                <I className="mt-0.5 size-4 shrink-0 text-foreground-lighter" aria-hidden />
                <div>
                  <div className="font-medium text-foreground">{title as string}</div>
                  <div className="text-xs text-foreground-light">{text as string}</div>
                </div>
              </div>
            );
          })}
          <p className="text-xs text-foreground-lighter">
            Open and click tracking are off: tracking pixels and rewritten links hurt the placement of one-to-one business email.
          </p>
        </SectionCard>
      </div>
    </>
  );
}
