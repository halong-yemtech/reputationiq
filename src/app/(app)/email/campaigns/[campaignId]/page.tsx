import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { CampaignActions } from "@/components/outreach/campaign-actions";
import { CampaignForm } from "@/components/outreach/campaign-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchAudiencePreview, fetchEmailCampaign, fetchProfileNames } from "@/lib/data/queries";
import { formatAudMicros, microsToAudInput } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";
import { loadCampaignFormOptions } from "../load";

export const metadata: Metadata = { title: "Campaign" };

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
  const [preview, options, names] = await Promise.all([
    fetchAudiencePreview(client, c.id),
    editable ? loadCampaignFormOptions(client, org.organisation_id) : Promise.resolve(null),
    fetchProfileNames(client, [c.submitted_by, c.approved_by].filter((x): x is string => Boolean(x))),
  ]);

  return (
    <>
      <PageHeader
        title={c.name}
        description={c.description ?? undefined}
        actions={<CampaignActions campaign={c} canManage={canManage} canApprove={can(org, "campaigns.approve")} />}
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
        <SyntheticBadge synthetic={c.is_synthetic} />
        {c.approved_at ? (
          <span className="text-foreground-light">
            Approved <DateTime value={c.approved_at} />
            {c.approved_by ? ` by ${names.get(c.approved_by) ?? "a member"}` : ""}
          </span>
        ) : null}
        <Link href={`/email/queue?campaign_id=${c.id}`} className="text-brand-link hover:underline">
          Emails
        </Link>
        <Link href="/email/campaigns" className="text-brand-link hover:underline">
          All campaigns
        </Link>
      </div>
      {c.status_note ? (
        <Alert>
          <AlertTitle>{c.pause_reason ? `Paused: ${humanise(c.pause_reason)}` : "Note"}</AlertTitle>
          <AlertDescription>{c.status_note}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Audience now</CardTitle>
            <CardDescription>Qualified, compliance-eligible leads matching the audience.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm tabular-nums">
            <div>{preview.matching_leads} matching leads</div>
            <div>{preview.with_eligible_contact} with an eligible contact (recorded consent)</div>
            <div className="text-foreground-light">{preview.already_in_a_sequence} already in a sequence</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Sequence</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-1 text-sm">
              {steps.map((s) => (
                <li key={s.id}>
                  {s.step_number}. {s.version.template.name} v{s.version.version}
                  <span className="text-foreground-lighter">
                    {s.step_number === 1 ? " · first" : ` · ${s.delay_days} days later`}
                    {s.version.status !== "approved" ? ` · ${s.version.status}` : ""}
                  </span>
                </li>
              ))}
              {steps.length === 0 ? <li className="text-foreground-light">No steps.</li> : null}
            </ol>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Limits</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <div>{c.daily_send_limit} emails a day, up to {c.max_recipients} businesses</div>
            <div>Budget {formatAudMicros(c.budget_micros)}</div>
            <div>
              {String(c.send_window_start).padStart(2, "0")}:00–{String(c.send_window_end).padStart(2, "0")}:00 recipient&apos;s time,
              days {c.send_days.join(", ")}
            </div>
          </CardContent>
        </Card>
      </div>

      {editable && options ? (
        <Card>
          <CardHeader>
            <CardTitle>Edit</CardTitle>
            <CardDescription>
              {c.status === "approved" || c.status === "paused"
                ? "Changing the audience, identity, steps, limits, budget or window sends the campaign back for approval."
                : "Changes to a campaign awaiting approval return it to draft."}
            </CardDescription>
          </CardHeader>
          <CardContent>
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
                steps: steps.map((s) => ({ templateVersionId: s.template_version_id, delayDays: s.delay_days })),
              }}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Recipients</CardTitle>
          <CardDescription>One sequence per business. Stops are recorded with their reason.</CardDescription>
        </CardHeader>
        <CardContent>
          {enrolments.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No businesses enrolled yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Business</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Step</TableHead>
                  <TableHead>Enrolled</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {enrolments.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      <Link href={`/inbox/${e.conversation_id}`} className="text-brand-link hover:underline">
                        {e.business?.display_name ?? "Business"}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(e.status === "active" ? "running" : e.stop_reason === "sequence_complete" ? "completed" : "cancelled")}>
                        {e.status === "active" ? "Active" : humanise(e.stop_reason ?? e.status)}
                      </StatusBadge>
                      {e.paused_until ? (
                        <div className="text-xs text-foreground-lighter">
                          Waiting until <DateTime value={e.paused_until} relative={false} />
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{e.current_step}</TableCell>
                    <TableCell>
                      <DateTime value={e.enrolled_at} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
