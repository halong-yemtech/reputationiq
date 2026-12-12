import {
  AtSignIcon,
  BadgeCheckIcon,
  ClockIcon,
  GaugeIcon,
  LinkIcon,
  MailIcon,
  SettingsIcon,
  TriangleAlertIcon,
  WebhookIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DetailGrid, DetailItem, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { IdentityDialog, IdentityStatusActions } from "@/components/outreach/admin-forms";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { fetchSendingIdentities } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Email Settings" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function EmailSettingsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "email.settings")) return <AccessDenied permission="email.settings" />;
  const identities = await fetchSendingIdentities(await createClient(), org.organisation_id);
  const unsubscribeReady = Boolean(process.env.UNSUBSCRIBE_TOKEN_SECRET && process.env.APP_BASE_URL);
  const webhookReady = Boolean(process.env.EMAIL_WEBHOOK_SECRET);

  const approved = identities.filter((i) => i.status === "approved");
  const pending = identities.filter((i) => i.status === "pending_verification").length;
  const suspended = identities.filter((i) => i.status === "suspended").length;
  const dailyCapacity = approved.reduce((s, i) => s + i.daily_limit, 0);
  const statuses = [...new Set(identities.map((i) => i.status))].sort();
  const providers = [...new Set(identities.map((i) => i.provider_key))].sort();

  const checksOf = (i: (typeof identities)[number]) => {
    if (i.provider_key === "simulated") return "not_applicable";
    const verified = [i.spf_verified, i.dkim_verified, i.dmarc_verified].filter(Boolean).length;
    return verified === 3 ? "all" : verified === 0 ? "none" : "some";
  };
  const checkOptions = [
    { value: "all", label: "All verified" },
    { value: "some", label: "Partly verified" },
    { value: "none", label: "None verified" },
    { value: "not_applicable", label: "Not applicable (simulated)" },
  ];

  const rows: DataRow[] = identities.map((i) => ({
    id: i.id,
    search: `${i.label} ${i.from_name} ${i.from_address} ${i.reply_domain} ${i.company_name} ${i.company_abn ?? ""} ${i.postal_address} ${humanise(i.provider_key)} ${humanise(i.status)} ${i.status_reason ?? ""}`,
    facets: { status: i.status, provider: i.provider_key, checks: checksOf(i) },
    sort: {
      identity: i.label,
      sender: i.company_name,
      checks: checksOf(i),
      limits: i.daily_limit,
      perMinute: i.per_minute_limit,
      cost: i.cost_micros_per_email,
      status: i.status,
    },
    export: {
      identity: `${i.label} <${i.from_address}>`,
      checks: checkOptions.find((o) => o.value === checksOf(i))?.label,
      status: humanise(i.status),
    },
    cells: {
      identity: (
        <div className="flex max-w-72 items-start gap-3 whitespace-normal">
          <span aria-hidden className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-200 text-foreground-lighter">
            <MailIcon className="size-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{i.label}</span>
              <SyntheticBadge synthetic={i.is_synthetic} />
            </div>
            <div className="font-mono text-xs break-all">
              {i.from_name} &lt;{i.from_address}&gt;
            </div>
            <div className="text-xs text-foreground-lighter">
              {humanise(i.provider_key)} · replies to reply+…@{i.reply_domain}
            </div>
          </div>
        </div>
      ),
      sender: (
        <div className="max-w-64 text-xs whitespace-normal">
          {i.company_name}
          {i.company_abn ? ` (ABN ${i.company_abn})` : ""}
          <div className="text-foreground-lighter">{i.postal_address}</div>
        </div>
      ),
      checks:
        i.provider_key === "simulated" ? (
          <span className="text-xs text-foreground-lighter">Not applicable (simulated)</span>
        ) : (
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["SPF", i.spf_verified],
                ["DKIM", i.dkim_verified],
                ["DMARC", i.dmarc_verified],
              ] as const
            ).map(([name, ok]) => (
              <StatusBadge key={name} tone={ok ? "ok" : "warning"}>
                {name} {ok ? "verified" : "not verified"}
              </StatusBadge>
            ))}
          </div>
        ),
      limits: (
        <div className="text-xs tabular-nums">
          {n(i.daily_limit)}/day
          <div className="text-foreground-lighter">
            {n(i.per_minute_limit)}/min · {formatAudMicros(i.cost_micros_per_email)} per email
          </div>
        </div>
      ),
      perMinute: <span className="tabular-nums">{n(i.per_minute_limit)}</span>,
      cost: <span className="tabular-nums">{formatAudMicros(i.cost_micros_per_email)}</span>,
      status: (
        <div className="max-w-48 space-y-1 whitespace-normal">
          <StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>
          {i.status_reason ? <div className="text-xs text-foreground-lighter">{i.status_reason}</div> : null}
        </div>
      ),
      actions: (
        <div className="flex justify-end gap-1">
          {i.status !== "retired" ? <IdentityDialog organisationId={org.organisation_id} identity={i} /> : null}
          <IdentityStatusActions identity={i} />
        </div>
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Email Settings"
        description="Approved sending identities. Only the simulated provider exists: no real email can be sent until you select a provider, its terms are reviewed and live sending is explicitly approved."
        actions={<IdentityDialog organisationId={org.organisation_id} />}
      />
      {!unsubscribeReady || !webhookReady ? (
        <Alert>
          <TriangleAlertIcon className="text-warning" />
          <AlertTitle>Configuration needed</AlertTitle>
          <AlertDescription>
            {!unsubscribeReady
              ? "UNSUBSCRIBE_TOKEN_SECRET and APP_BASE_URL are not set, so commercial email is blocked (no unsubscribe link can be built). "
              : ""}
            {!webhookReady ? "EMAIL_WEBHOOK_SECRET is not set, so the email webhook refuses events." : ""}
          </AlertDescription>
        </Alert>
      ) : null}

      <StatCardGrid>
        <StatCard label="Sending identities" value={n(identities.length)} icon={AtSignIcon} hint={`${n(suspended)} suspended`} />
        <StatCard
          label="Approved to send"
          value={n(approved.length)}
          icon={BadgeCheckIcon}
          tone={approved.length > 0 ? "brand" : "default"}
          hint="Campaigns can use these"
        />
        <StatCard
          label="Pending verification"
          value={n(pending)}
          icon={ClockIcon}
          tone={pending > 0 ? "warning" : "default"}
          hint="Approve before they can send"
        />
        <StatCard label="Daily sending limit" value={n(dailyCapacity)} icon={GaugeIcon} hint="Across approved identities" />
      </StatCardGrid>

      <SectionCard title="Delivery configuration" icon={SettingsIcon} description="Server settings that commercial email depends on.">
        <DetailGrid columns={2}>
          <DetailItem label="Unsubscribe links" icon={LinkIcon}>
            {unsubscribeReady ? (
              <StatusBadge tone="ok">Configured</StatusBadge>
            ) : (
              <StatusBadge tone="critical">Not configured: commercial email blocked</StatusBadge>
            )}
          </DetailItem>
          <DetailItem label="Email webhook" icon={WebhookIcon}>
            {webhookReady ? (
              <StatusBadge tone="ok">Configured</StatusBadge>
            ) : (
              <StatusBadge tone="warning">Not configured: events refused</StatusBadge>
            )}
          </DetailItem>
        </DetailGrid>
      </SectionCard>

      <DataTable
        noun="identities"
        searchPlaceholder="Label, address, domain or company"
        columns={[
          { key: "identity", header: "Identity" },
          { key: "sender", header: "Sender identification", hideBelow: "lg" },
          { key: "checks", header: "Domain checks", hideBelow: "md" },
          { key: "limits", header: "Daily limit", format: "count", summary: "sum", hideBelow: "md" },
          { key: "perMinute", header: "Per minute", align: "right", format: "count", hidden: true },
          { key: "cost", header: "Cost per email", align: "right", format: "aud_micros", hidden: true },
          { key: "status", header: "Status" },
          { key: "actions", header: "Actions", srOnlyHeader: true, align: "right", className: "w-px" },
        ]}
        facets={[
          { key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) },
          { key: "provider", label: "Provider", allLabel: "Any provider", options: providers.map((p) => ({ value: p, label: humanise(p) })) },
          { key: "checks", label: "Domain checks", allLabel: "Any domain checks", options: checkOptions.filter((o) => identities.some((i) => checksOf(i) === o.value)) },
        ]}
        rows={rows}
        defaultSort={{ key: "identity", dir: "asc" }}
        empty={
          <EmptyState
            icon={AtSignIcon}
            title="No sending identities yet"
            description="Add one with New identity. It must be approved before any campaign can use it."
          />
        }
      />
    </>
  );
}
