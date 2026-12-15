import { BanIcon, BotIcon, GlobeIcon, MailSearchIcon, MailXIcon, ScaleIcon, ShieldBanIcon, UserIcon } from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { SegmentedLinks } from "@/components/common/segmented-links";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise } from "@/components/common/status-badge";
import { AddSuppressionForm, OutreachPolicyForm, RemoveSuppressionButton, WebsiteLookupPolicyForm } from "@/components/outreach/admin-forms";
import { fetchOutreachPolicy, fetchProfileNames, fetchSuppressions } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Compliance" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");
const LIST_LIMIT = 200;

const STATUS_OPTIONS = [
  { value: "active", label: "Active", href: "/admin/compliance" },
  { value: "removed", label: "Removed", href: "/admin/compliance?status=removed" },
  { value: "all", label: "All", href: "/admin/compliance?status=all" },
] as const;

export default async function CompliancePage(props: PageProps<"/admin/compliance">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "contacts.read")) return <AccessDenied permission="contacts.read" />;
  const raw = await props.searchParams;
  const status = first(raw.status) === "removed" ? "removed" : first(raw.status) === "all" ? "all" : "active";
  const client = await createClient();
  const [policy, suppressions] = await Promise.all([
    fetchOutreachPolicy(client, org.organisation_id),
    fetchSuppressions(client, org.organisation_id, { status }),
  ]);
  const names = await fetchProfileNames(client, suppressions.flatMap((s) => (s.created_by ? [s.created_by] : [])));
  const canCompliance = can(org, "compliance.manage");

  const inView = suppressions.length;
  const domains = suppressions.filter((s) => s.kind === "domain").length;
  const automatic = suppressions.filter((s) => !s.created_by).length;
  const reasons = [...new Set(suppressions.map((s) => s.reason))].sort();
  const viewLabel = status === "active" ? "Active suppressions" : status === "removed" ? "Removed suppressions" : "Suppressions (all)";

  const rows: DataRow[] = suppressions.map((s) => ({
    id: s.id,
    search: `${s.value} ${humanise(s.reason)} ${s.note ?? ""} ${s.removal_reason ?? ""} ${s.created_by ? (names.get(s.created_by) ?? "") : "Automatic"}`,
    facets: { reason: s.reason, kind: s.kind, source: s.created_by ? "manual" : "automatic", state: s.removed_at ? "removed" : "active" },
    sort: { value: s.value, reason: s.reason, added: s.created_at },
    export: { reason: humanise(s.reason) },
    cells: {
      value: (
        <div className="max-w-80 whitespace-normal">
          <div className="flex flex-wrap items-center gap-2">
            {s.kind === "domain" ? (
              <GlobeIcon className="size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
            ) : (
              <MailXIcon className="size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
            )}
            <span className="font-mono text-xs break-all text-foreground">{s.value}</span>
            {s.kind === "domain" ? <StatusBadge tone="info">Domain</StatusBadge> : null}
            {s.removed_at ? <StatusBadge tone="neutral">Removed</StatusBadge> : null}
          </div>
          {s.removed_at ? (
            <div className="mt-0.5 text-xs text-foreground-lighter">
              Removed <DateTime value={s.removed_at} />: {s.removal_reason}
            </div>
          ) : null}
        </div>
      ),
      reason: (
        <div className="max-w-64 text-xs whitespace-normal">
          {humanise(s.reason)}
          {s.note ? <div className="text-foreground-lighter">{s.note}</div> : null}
        </div>
      ),
      added: (
        <div className="text-xs">
          <DateTime value={s.created_at} />
          <div className="flex items-center gap-1 text-foreground-lighter">
            {s.created_by ? <UserIcon className="size-3" aria-hidden /> : <BotIcon className="size-3" aria-hidden />}
            {s.created_by ? (names.get(s.created_by) ?? "A member") : "Automatic"}
          </div>
        </div>
      ),
      actions: !s.removed_at ? (
        <RemoveSuppressionButton suppressionId={s.id} needsConsent={["unsubscribe", "complaint", "declined"].includes(s.reason)} />
      ) : null,
    },
  }));

  return (
    <>
      <PageHeader
        title="Compliance"
        description="Outreach consent policy and the suppression list. Suppressed addresses never receive commercial email; removing a recipient's own request needs new express consent."
      >
        <StatCardGrid>
          <StatCard
            label={viewLabel}
            value={`${n(inView)}${inView >= LIST_LIMIT ? "+" : ""}`}
            icon={ShieldBanIcon}
            tone="brand"
            hint={inView >= LIST_LIMIT ? `Showing the latest ${LIST_LIMIT}` : "In this view"}
          />
          <StatCard label="Domains" value={n(domains)} icon={GlobeIcon} hint="Whole-domain entries" />
          <StatCard label="Added automatically" value={n(automatic)} icon={BotIcon} hint="Unsubscribes, bounces, complaints, declines" />
          <StatCard
            label="Inferred consent from publication"
            value={policy.allow_conspicuous_publication ? "Allowed" : "Off"}
            icon={ScaleIcon}
            tone={policy.allow_conspicuous_publication ? "warning" : "default"}
            hint={policy.legal_review_reference ? `Legal review ${policy.legal_review_reference}` : "No legal review recorded"}
          />
        </StatCardGrid>
      </PageHeader>


      <SectionCard
        title="Consent policy"
        icon={ScaleIcon}
        description={
          <>
            Spam Act: consent is required for commercial email and we must be able to prove it. Express consent with evidence is always
            accepted; inferred consent from an existing relationship needs a second person&apos;s verification.
          </>
        }
      >
        <OutreachPolicyForm
          organisationId={org.organisation_id}
          allow={policy.allow_conspicuous_publication}
          reference={policy.legal_review_reference}
          isOwner={canCompliance && org.role_rank >= 100}
        />
        {policy.changed_at ? (
          <p className="mt-3 text-xs text-foreground-lighter">
            Last changed <DateTime value={policy.changed_at} />
          </p>
        ) : null}
      </SectionCard>

      <SectionCard
        title="Website lookups"
        icon={MailSearchIcon}
        description={
          <>
            Lets staff find the email addresses a business publishes on its own website (Contacts, Find email on website, or Find missing
            emails on the business list). Off by default; only an owner can change it.
          </>
        }
      >
        <WebsiteLookupPolicyForm
          organisationId={org.organisation_id}
          enabled={policy.allow_website_lookups}
          isOwner={canCompliance && org.role_rank >= 100}
        />
        {policy.website_lookups_changed_at ? (
          <p className="mt-3 text-xs text-foreground-lighter">
            Last changed <DateTime value={policy.website_lookups_changed_at} />
          </p>
        ) : null}
      </SectionCard>

      {can(org, "contacts.manage") ? (
        <SectionCard
          title="Suppress an address or domain"
          icon={BanIcon}
          description="Once suppressed, no email is sent to it."
        >
          <AddSuppressionForm organisationId={org.organisation_id} />
        </SectionCard>
      ) : null}

      <section className="space-y-3">
        <SectionHeading
          title="Suppression list"
          description="Unsubscribes, hard bounces, complaints and declines are added automatically."
          actions={<SegmentedLinks label="Suppression status" value={status} options={STATUS_OPTIONS} />}
        />
        <DataTable
          noun="entries"
          searchPlaceholder="Address, domain or note"
          columns={[
            { key: "value", header: "Address or domain" },
            { key: "reason", header: "Reason" },
            { key: "added", header: "Added", format: "date", hideBelow: "md" },
            ...(canCompliance ? [{ key: "actions", header: "Actions", srOnlyHeader: true, align: "right" as const, className: "w-px" }] : []),
          ]}
          facets={[
            { key: "reason", label: "Reason", allLabel: "Any reason", options: reasons.map((r) => ({ value: r, label: humanise(r) })) },
            {
              key: "kind",
              label: "Kind",
              allLabel: "Addresses and domains",
              options: [
                { value: "address", label: "Addresses" },
                { value: "domain", label: "Domains" },
              ],
            },
            {
              key: "source",
              label: "Added by",
              allLabel: "Automatic and manual",
              options: [
                { value: "automatic", label: "Automatic" },
                { value: "manual", label: "A member" },
              ],
            },
            ...(status === "all"
              ? [
                  {
                    key: "state",
                    label: "State",
                    allLabel: "Active and removed",
                    options: [
                      { value: "active", label: "Active" },
                      { value: "removed", label: "Removed" },
                    ],
                  },
                ]
              : []),
          ]}
          rows={rows}
          defaultSort={{ key: "added", dir: "desc" }}
          empty={
            <EmptyState
              icon={ShieldBanIcon}
              title={status === "removed" ? "Nothing has been removed" : "Nothing is suppressed"}
              description={
                status === "removed"
                  ? "Suppressions that are lifted appear here with the reason."
                  : "Unsubscribes, hard bounces, complaints and declines will appear here automatically."
              }
            />
          }
        />
      </section>
    </>
  );
}
