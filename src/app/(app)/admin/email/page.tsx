import {
  AtSignIcon,
  BadgeCheckIcon,
  Building2Icon,
  CalendarOffIcon,
  ClockIcon,
  GaugeIcon,
  InboxIcon,
  LinkIcon,
  MailIcon,
  MousePointerClickIcon,
  SettingsIcon,
  ShoppingCartIcon,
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
import {
  AddPublicHolidayForm,
  IdentityDialog,
  IdentityStatusActions,
  IdentityTrackingForm,
  RemovePublicHolidayButton,
  TestInboxForm,
} from "@/components/outreach/admin-forms";
import { CompanyProfileForm } from "@/components/orders/company-profile-form";
import { OrderPageForm } from "@/components/orders/order-page-form";
import { GoogleEmailSetupCard } from "@/components/outreach/google-email-setup";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { fetchGoogleEmailSettings, fetchGoogleReportEmails } from "@/lib/data/google-emails";
import { fetchCompanyProfile } from "@/lib/data/orders";
import {
  fetchOrderPageSettings,
  fetchOutreachPolicy,
  fetchPublicHolidays,
  fetchSendingIdentities,
  fetchSystemHealth,
} from "@/lib/data/queries";
import { formatDateValue } from "@/lib/format-value";
import { formatAudMicros } from "@/lib/money";
import { deploymentLiveFlag } from "@/lib/safety/live-mode";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Email Settings" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function EmailSettingsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "email.settings")) return <AccessDenied permission="email.settings" />;
  const client = await createClient();
  const canReadPolicy = can(org, "contacts.read");
  const canManageCampaigns = can(org, "campaigns.manage");
  const today = new Date().toISOString().slice(0, 10);
  const canReadOrders = can(org, "orders.read");
  const [identities, policy, holidays, orderPage, googleSettings, googleEmails, health, company] = await Promise.all([
    fetchSendingIdentities(client, org.organisation_id),
    canReadPolicy ? fetchOutreachPolicy(client, org.organisation_id) : Promise.resolve(null),
    can(org, "campaigns.read") ? fetchPublicHolidays(client, org.organisation_id, today) : Promise.resolve([]),
    canReadOrders ? fetchOrderPageSettings(client, org.organisation_id) : Promise.resolve(null),
    // Google report emails: degrade to "needs the database update" rather than failing the page.
    fetchGoogleEmailSettings(client, org.organisation_id).catch(() => ({ available: false, settings: null })),
    canReadOrders ? fetchGoogleReportEmails(client, org.organisation_id, { limit: 1 }).catch(() => null) : Promise.resolve(null),
    can(org, "automation.read") ? fetchSystemHealth(client, org.organisation_id).catch(() => null) : Promise.resolve(undefined),
    // Degrades to "needs the database update" rather than failing the page.
    canReadOrders ? fetchCompanyProfile(client, org.organisation_id).catch(() => null) : Promise.resolve(null),
  ]);
  const isOwner = can(org, "compliance.manage") && org.role_rank >= 100;
  const deploymentLive = deploymentLiveFlag();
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
        description="Sending identities, the test inbox, tracking and the public holidays sending skips. Outreach is in phase 1: campaigns are test campaigns and email only the test inbox."
        actions={<IdentityDialog organisationId={org.organisation_id} />}
      >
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
      </PageHeader>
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


      <SectionCard
        title="Test inbox"
        icon={InboxIcon}
        description="Outreach phase 1: test campaigns send here, never to a business. Owner only."
      >
        {policy ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <StatusBadge tone={policy.test_inbox_address ? "ok" : "warning"}>
                {policy.test_inbox_address ? "Test inbox set" : "No test inbox: test email is held"}
              </StatusBadge>
              <StatusBadge tone={policy.test_inbox_live ? (deploymentLive ? "ok" : "warning") : "neutral"}>
                {policy.test_inbox_live
                  ? deploymentLive
                    ? "Real email to the test inbox"
                    : "Real email on, but LIVE_SIDE_EFFECTS_ENABLED is off: simulated"
                  : "Simulated test email"}
              </StatusBadge>
            </div>
            <TestInboxForm
              organisationId={org.organisation_id}
              address={policy.test_inbox_address}
              live={policy.test_inbox_live}
              isOwner={isOwner}
            />
          </div>
        ) : (
          <p className="text-sm text-foreground-light">Seeing the test inbox needs the contacts.read permission.</p>
        )}
      </SectionCard>

      <SectionCard
        title="Order page"
        icon={ShoppingCartIcon}
        description="The website page a business orders removals on, linked from email with {{order_url}}. Owner only."
      >
        {canReadOrders ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <StatusBadge tone={orderPage?.enabled ? "ok" : "neutral"}>
                {orderPage?.enabled ? "Taking orders" : "Off: takes no orders"}
              </StatusBadge>
              {orderPage?.base_url ? <StatusBadge tone="neutral">{orderPage.base_url}</StatusBadge> : null}
            </div>
            <OrderPageForm
              organisationId={org.organisation_id}
              enabled={orderPage?.enabled ?? false}
              baseUrl={orderPage?.base_url ?? null}
              isOwner={can(org, "orders.manage") && org.role_rank >= 100}
            />
          </div>
        ) : (
          <p className="text-sm text-foreground-light">Seeing the order page needs the orders.read permission.</p>
        )}
      </SectionCard>

      <SectionCard
        title="Company on documents"
        icon={Building2Icon}
        description="Our company as the letter of authorisation names it: the letterhead, the authorised party and the footer. Owner only. Letters already made keep the details they were made with."
      >
        {company ? (
          <CompanyProfileForm organisationId={org.organisation_id} company={company} />
        ) : canReadOrders ? (
          <p className="text-sm text-foreground-light">The company details need the latest database update.</p>
        ) : (
          <p className="text-sm text-foreground-light">Seeing the company details needs the orders.read permission.</p>
        )}
      </SectionCard>

      <GoogleEmailSetupCard
        organisationId={org.organisation_id}
        available={googleSettings.available}
        settings={googleSettings.settings}
        emails={googleEmails}
        checks={{
          baseUrl: process.env.APP_BASE_URL?.trim() || null,
          inboundSecretSet: (process.env.MAILERSEND_INBOUND_SECRET ?? "").length >= 16,
          // undefined: unknown (no permission, or the read failed).
          workerLastRunAt: health ? (health.worker_runs.map((r) => r.started_at).sort().at(-1) ?? null) : undefined,
        }}
      />

      <SectionCard
        title="Open and click tracking"
        icon={MousePointerClickIcon}
        description="Per sending identity, off by default. Recommended: on for the identity used with the test inbox, off for prospects until the owner decides."
      >
        {identities.filter((i) => i.status !== "retired").length === 0 ? (
          <p className="text-sm text-foreground-light">No sending identities yet.</p>
        ) : (
          <div className="divide-y divide-border">
            {identities
              .filter((i) => i.status !== "retired")
              .map((i) => (
                <div key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">{i.label}</div>
                    <div className="font-mono text-xs break-all text-foreground-lighter">{i.from_address}</div>
                  </div>
                  <IdentityTrackingForm identity={i} canEdit />
                </div>
              ))}
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="Public holidays"
        icon={CalendarOffIcon}
        description="Campaigns that skip public holidays send nothing on these days in the recipient's state, and do not count them as business days for follow-ups."
      >
        <div className="space-y-4">
          {/* Every state's days for several years: a filterable, paged table keeps the page short. */}
          <DataTable
            noun="holidays"
            searchPlaceholder="Holiday or date"
            pageSize={10}
            columns={[
              { key: "date", header: "Date", sortable: true },
              { key: "state", header: "State" },
              { key: "name", header: "Holiday" },
              { key: "source", header: "Source", hideBelow: "md" },
              { key: "actions", header: "", align: "right" },
            ]}
            facets={[
              {
                key: "state",
                label: "State",
                allLabel: "Every state",
                options: [
                  { value: "national", label: "National" },
                  ...["NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"].map((code) => ({ value: code, label: code })),
                ],
              },
            ]}
            rows={holidays.map((h) => ({
              id: h.id,
              search: `${h.name} ${h.state ?? "national"} ${formatDateValue(h.holiday_date)}`,
              // A national day applies in every state; it is listed once, as National.
              facets: { state: h.state ?? "national" },
              sort: { date: h.holiday_date },
              cells: {
                date: <span className="tabular-nums">{formatDateValue(h.holiday_date)}</span>,
                state: h.state ?? "National",
                name: h.name,
                source: <span className="text-foreground-lighter">{h.organisation_id ? "Added by staff" : "Built in"}</span>,
                actions: h.organisation_id && canManageCampaigns ? <RemovePublicHolidayButton holidayId={h.id} /> : null,
              },
            }))}
            empty={<EmptyState icon={CalendarOffIcon} title="No upcoming holidays" description="Built-in days are added for three years ahead each January." />}
          />
          {canManageCampaigns ? <AddPublicHolidayForm organisationId={org.organisation_id} /> : null}
          <p className="text-xs text-foreground-lighter">
            Built in: every state&apos;s and territory&apos;s public holidays, generated by rule and kept three years ahead (regional
            days, such as Melbourne Cup or the Brisbane show, are skipped across their state). Add your organisation&apos;s own days
            here.
          </p>
        </div>
      </SectionCard>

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
