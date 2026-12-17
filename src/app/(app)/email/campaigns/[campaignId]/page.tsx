import {
  CalendarDaysIcon,
  ClockIcon,
  GaugeIcon,
  InfoIcon,
  ListOrderedIcon,
  MailCheckIcon,
  MailIcon,
  PauseCircleIcon,
  PencilIcon,
  RepeatIcon,
  UserCheckIcon,
  UsersIcon,
  WalletIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, DetailLayout, SectionCard, Timeline } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { CampaignActions } from "@/components/outreach/campaign-actions";
import { CampaignForm } from "@/components/outreach/campaign-form";
import { ProgrammeDetail } from "@/components/outreach/programme-detail";
import { ProgrammeForm } from "@/components/outreach/programme-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  fetchAudiencePreview,
  fetchEmailCampaign,
  fetchOutreachExclusionRules,
  fetchOutreachProgramme,
  fetchProfileNames,
  type EmailCampaignRow,
} from "@/lib/data/queries";
import { formatAudMicros, microsToAudInput } from "@/lib/money";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation, type Membership } from "@/server/auth/session";
import { loadCampaignFormOptions, loadProgrammeFormOptions } from "../load";

export const metadata: Metadata = { title: "Campaign" };

/** ISO weekdays, as stored in send_days. */
const WEEKDAYS: Record<number, string> = { 1: "Mon", 2: "Tue", 3: "Wed", 4: "Thu", 5: "Fri", 6: "Sat", 7: "Sun" };
const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;
const n = (v: number) => v.toLocaleString("en-AU");

export default async function CampaignPage(props: PageProps<"/email/campaigns/[campaignId]">) {
  const { campaignId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.read")) return <AccessDenied permission="campaigns.read" />;
  if (!isUuid(campaignId)) notFound();
  const client = await createClient();
  const data = await fetchEmailCampaign(client, org.organisation_id, campaignId);
  if (!data) notFound();
  const { campaign: c, steps, enrolments } = data;
  const canManage = can(org, "campaigns.manage");
  const editable = canManage && ["draft", "pending_approval", "approved", "paused"].includes(c.status);
  if (c.kind === "programme") {
    return <ProgrammePage client={client} org={org} campaign={c} canManage={canManage} editable={editable} />;
  }
  const [preview, options, names] = await Promise.all([
    fetchAudiencePreview(client, c.id),
    editable ? loadCampaignFormOptions(client, org.organisation_id) : Promise.resolve(null),
    fetchProfileNames(client, [c.submitted_by, c.approved_by].filter((x): x is string => Boolean(x))),
  ]);

  const activeEnrolments = enrolments.filter((e) => e.status === "active").length;
  const outcome = (e: (typeof enrolments)[number]) => (e.status === "active" ? "active" : (e.stop_reason ?? e.status));
  const outcomes = [...new Set(enrolments.map(outcome))].sort();
  const stepNumbers = [...new Set(enrolments.map((e) => e.current_step))].sort((a, b) => a - b);
  const outcomeLabel = (e: (typeof enrolments)[number]) => (e.status === "active" ? "Active" : humanise(e.stop_reason ?? e.status));
  const recipientRows: DataRow[] = enrolments.map((e) => ({
    id: e.id,
    search: `${e.business?.display_name ?? ""} ${outcomeLabel(e)}`,
    facets: { outcome: outcome(e), step: String(e.current_step) },
    sort: {
      business: e.business?.display_name ?? "",
      status: outcome(e),
      step: e.current_step,
      enrolled: e.enrolled_at,
      waiting: e.paused_until,
      finished: e.finished_at,
    },
    export: { status: outcomeLabel(e) },
    cells: {
      business: (
        <Link href={`/inbox/${e.conversation_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
          {e.business?.display_name ?? "Business"}
        </Link>
      ),
      status: (
        <div>
          <StatusBadge
            tone={toneForStatus(e.status === "active" ? "running" : e.stop_reason === "sequence_complete" ? "completed" : "cancelled")}
          >
            {outcomeLabel(e)}
          </StatusBadge>
          {e.paused_until ? (
            <div className="mt-1 text-xs text-foreground-lighter">
              Waiting until <DateTime value={e.paused_until} relative={false} />
            </div>
          ) : null}
        </div>
      ),
      step: <span className="tabular-nums">{e.current_step}</span>,
      enrolled: (
        <span className="text-xs">
          <DateTime value={e.enrolled_at} />
        </span>
      ),
      waiting: e.paused_until ? (
        <span className="text-xs">
          <DateTime value={e.paused_until} relative={false} />
        </span>
      ) : (
        "—"
      ),
      finished: e.finished_at ? (
        <span className="text-xs">
          <DateTime value={e.finished_at} />
        </span>
      ) : (
        "—"
      ),
    },
  }));

  return (
    <>
      <div className="space-y-3">
        <BackLink href="/email/campaigns">Campaigns</BackLink>
        <PageHeader
          title={c.name}
          description={c.description ?? undefined}
          meta={
            <>
              <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
              {c.test_mode ? <StatusBadge tone="info">Test: emails go to the test inbox only</StatusBadge> : null}
              {c.approved_at ? (
                <span className="text-xs text-foreground-lighter">
                  Approved <DateTime value={c.approved_at} />
                  {c.approved_by ? ` by ${names.get(c.approved_by) ?? "a member"}` : ""}
                </span>
              ) : null}
            </>
          }
          actions={
            <>
              <Button variant="outline" asChild>
                <Link href={`/email/queue?campaign_id=${c.id}`}>
                  <MailIcon /> Emails
                </Link>
              </Button>
              <CampaignActions campaign={c} canManage={canManage} canApprove={can(org, "campaigns.approve")} />
            </>
          }
        />
      </div>
      {c.status_note ? (
        <Alert>
          {c.pause_reason ? <PauseCircleIcon /> : <InfoIcon />}
          <AlertTitle>{c.pause_reason ? `Paused: ${humanise(c.pause_reason)}` : "Note"}</AlertTitle>
          <AlertDescription>{c.status_note}</AlertDescription>
        </Alert>
      ) : null}

      <StatCardGrid>
        <StatCard label="Matching leads" value={n(preview.matching_leads)} icon={UsersIcon} tone="brand" hint="Qualified, compliance-eligible leads in the audience now" />
        <StatCard
          label="With an eligible contact"
          value={n(preview.with_eligible_contact)}
          icon={MailCheckIcon}
          tone="info"
          hint="Recorded consent"
        />
        <StatCard label="Already in a sequence" value={n(preview.already_in_a_sequence)} icon={RepeatIcon} hint="Not enrolled twice" />
        <StatCard
          label="Enrolled"
          value={n(enrolments.length)}
          icon={UserCheckIcon}
          hint={`${n(activeEnrolments)} active${enrolments.length >= 200 ? " · latest 200 shown" : ""}`}
        />
      </StatCardGrid>

      <DetailLayout
        main={
          <>
            {editable && options ? (
              <SectionCard
                title="Edit"
                icon={PencilIcon}
                description={
                  c.status === "approved" || c.status === "paused"
                    ? "Changing the audience, identity, steps, limits, budget or window sends the campaign back for approval."
                    : "Changes to a campaign awaiting approval return it to draft."
                }
              >
                <CampaignForm
                  organisationId={org.organisation_id}
                  campaignId={c.id}
                  options={options}
                  initial={{
                    name: c.name,
                    description: c.description ?? "",
                    sendingIdentityId: c.sending_identity_id ?? "",
                    states: (c.audience.states ?? []) as never,
                    industryKeys: (c.audience.industry_keys ?? []) as never,
                    minScore: c.audience.min_score == null ? "" : String(c.audience.min_score),
                    dailySendLimit: c.daily_send_limit,
                    maxRecipients: c.max_recipients,
                    budgetAud: microsToAudInput(c.budget_micros),
                    windowStart: c.send_window_start,
                    windowEnd: c.send_window_end,
                    sendDays: c.send_days,
                    skipPublicHolidays: c.skip_public_holidays,
                    steps: steps.map((s) => ({ templateVersionId: s.template_version_id, delayDays: s.delay_days })),
                  }}
                />
              </SectionCard>
            ) : null}

            <section className="space-y-3">
              <SectionHeading title="Recipients" description="One sequence per business. Stops are recorded with their reason." />
              <DataTable
                noun="businesses"
                searchPlaceholder="Business name"
                columns={[
                  { key: "business", header: "Business", sortable: true },
                  { key: "status", header: "Status" },
                  { key: "step", header: "Step", align: "right", sortable: true },
                  { key: "enrolled", header: "Enrolled", sortable: true, hideBelow: "md", format: "date" },
                  { key: "waiting", header: "Waiting until", format: "date", hidden: true },
                  { key: "finished", header: "Finished", format: "date", hidden: true },
                ]}
                facets={[
                  ...(outcomes.length > 1
                    ? [{ key: "outcome", label: "Status", allLabel: "Any status", options: outcomes.map((o) => ({ value: o, label: humanise(o) })) }]
                    : []),
                  ...(stepNumbers.length > 1
                    ? [{ key: "step", label: "Step", allLabel: "Any step", options: stepNumbers.map((v) => ({ value: String(v), label: `Step ${v}` })) }]
                    : []),
                ]}
                rows={recipientRows}
                defaultSort={{ key: "enrolled", dir: "desc" }}
                empty={
                  <EmptyState
                    icon={UsersIcon}
                    title="No businesses enrolled yet"
                    description="Eligible leads are enrolled once the campaign is approved and active."
                  />
                }
              />
            </section>
          </>
        }
        side={
          <>
            <SectionCard title="Sequence" icon={ListOrderedIcon} description={`${steps.length} step${steps.length === 1 ? "" : "s"}`}>
              {steps.length === 0 ? (
                <p className="text-sm text-foreground-lighter">No steps.</p>
              ) : (
                <Timeline
                  items={steps.map((s) => ({
                    id: s.id,
                    icon: MailIcon,
                    tone: s.version.status !== "approved" ? ("warning" as const) : ("default" as const),
                    title: (
                      <>
                        <span className="font-medium">
                          {s.step_number}. {s.version.template.name}
                        </span>{" "}
                        <span className="text-foreground-lighter">v{s.version.version}</span>
                      </>
                    ),
                    meta: (
                      <>
                        {s.step_number === 1 ? "First email" : `${s.delay_days} business day${s.delay_days === 1 ? "" : "s"} later`}
                        {s.version.status !== "approved" ? ` · ${s.version.status}` : ""}
                      </>
                    ),
                  }))}
                />
              )}
            </SectionCard>
            <SectionCard title="Limits" icon={GaugeIcon}>
              <DetailGrid columns={2}>
                <DetailItem label="Emails a day" icon={MailIcon}>
                  <span className="tabular-nums">{n(c.daily_send_limit)}</span>
                </DetailItem>
                <DetailItem label="Businesses, at most" icon={UsersIcon}>
                  <span className="tabular-nums">{n(c.max_recipients)}</span>
                </DetailItem>
                <DetailItem label="Budget" icon={WalletIcon}>
                  <span className="tabular-nums">{formatAudMicros(c.budget_micros)}</span>
                </DetailItem>
                <DetailItem label="Sending window" icon={ClockIcon}>
                  {hour(c.send_window_start)}–{hour(c.send_window_end)}
                  <span className="block text-xs text-foreground-lighter">
                    Recipient&apos;s time{c.skip_public_holidays ? ", public holidays skipped" : ", public holidays included"}
                  </span>
                </DetailItem>
                <DetailItem label="Days" icon={CalendarDaysIcon} className="sm:col-span-2">
                  <span className="flex flex-wrap gap-1">
                    {c.send_days.map((d) => (
                      <span key={d} className="rounded-md border bg-surface-100 px-1.5 py-0.5 text-xs text-foreground-light">
                        {WEEKDAYS[d] ?? d}
                      </span>
                    ))}
                  </span>
                </DetailItem>
              </DetailGrid>
            </SectionCard>
          </>
        }
      />
    </>
  );
}

/** A programme (docs/OUTREACH_PROGRAMME.md): its cycle, today's volume, the ramp, the funnel and the exclusions. */
async function ProgrammePage({
  client,
  org,
  campaign: c,
  canManage,
  editable,
}: {
  client: SupabaseClient;
  org: Membership;
  campaign: EmailCampaignRow;
  canManage: boolean;
  editable: boolean;
}) {
  const [programme, rules, options, names] = await Promise.all([
    fetchOutreachProgramme(client, c.id),
    fetchOutreachExclusionRules(client, org.organisation_id),
    editable ? loadProgrammeFormOptions(client, org.organisation_id) : Promise.resolve(null),
    fetchProfileNames(client, [c.approved_by].filter((x): x is string => Boolean(x))),
  ]);
  const edit =
    editable && options && programme ? (
      <SectionCard
        title="Edit"
        description={
          c.status === "approved" || c.status === "paused"
            ? "Changing the audience, identity, template, ceiling or budget sends the programme back for approval. A new version of the same template does not."
            : "Changes to a programme awaiting approval return it to draft."
        }
      >
        <ProgrammeForm
          organisationId={org.organisation_id}
          campaignId={c.id}
          options={options}
          initial={{
            name: c.name,
            description: c.description ?? "",
            sendingIdentityId: c.sending_identity_id ?? "",
            templateId: programme.template.template_id ?? "",
            states: (c.audience.states ?? []) as never,
            industryKeys: (c.audience.industry_keys ?? []) as never,
            ceiling: c.daily_send_limit,
            budgetAud: microsToAudInput(c.budget_micros),
            skipPublicHolidays: c.skip_public_holidays,
          }}
        />
      </SectionCard>
    ) : null;
  return (
    <>
      <div className="space-y-3">
        <BackLink href="/email/campaigns">Campaigns</BackLink>
        <PageHeader
          title={c.name}
          description={c.description ?? "Every business on the list, one email per cycle, at a volume that rises only while delivery is healthy."}
          meta={
            <>
              <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
              <StatusBadge tone="neutral">Programme</StatusBadge>
              {c.test_mode ? <StatusBadge tone="info">Test: emails go to the test inbox only</StatusBadge> : null}
              {c.approved_at ? (
                <span className="text-xs text-foreground-lighter">
                  Approved <DateTime value={c.approved_at} />
                  {c.approved_by ? ` by ${names.get(c.approved_by) ?? "a member"}` : ""}
                </span>
              ) : null}
            </>
          }
          actions={
            <>
              <Button variant="outline" asChild>
                <Link href={`/email/queue?campaign_id=${c.id}`}>
                  <MailIcon /> Emails
                </Link>
              </Button>
              <CampaignActions campaign={c} canManage={canManage} canApprove={can(org, "campaigns.approve")} />
            </>
          }
        />
      </div>
      {c.status_note ? (
        <Alert>
          {c.pause_reason ? <PauseCircleIcon /> : <InfoIcon />}
          <AlertTitle>{c.pause_reason ? `Paused: ${humanise(c.pause_reason)}` : "Note"}</AlertTitle>
          <AlertDescription>{c.status_note}</AlertDescription>
        </Alert>
      ) : null}
      {programme ? (
        <ProgrammeDetail programme={programme} rules={rules} organisationId={org.organisation_id} canManage={canManage} edit={edit} />
      ) : (
        <Alert>
          <InfoIcon />
          <AlertTitle>Programme figures are unavailable</AlertTitle>
          <AlertDescription>The database does not have the outreach programme migration (20261217000100) yet.</AlertDescription>
        </Alert>
      )}
    </>
  );
}
