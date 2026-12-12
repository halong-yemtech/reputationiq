import { BadgeCheckIcon, FilePenLineIcon, LayoutTemplateIcon, ScanEyeIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { NewTemplateDialog } from "@/components/outreach/template-actions";
import { Badge } from "@/components/ui/badge";
import { fetchEmailTemplates } from "@/lib/data/queries";
import { TEMPLATE_CATEGORY_LABELS, type TemplateCategory } from "@/lib/email/variables";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Email Templates" };

const n = (v: number) => v.toLocaleString("en-AU");
const categoryLabel = (c: string) => TEMPLATE_CATEGORY_LABELS[c as TemplateCategory] ?? humanise(c);

export default async function EmailTemplatesPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "templates.read")) return <AccessDenied permission="templates.read" />;
  const templates = await fetchEmailTemplates(await createClient(), org.organisation_id);
  const canManage = can(org, "templates.manage");

  const enriched = templates.map((t) => ({
    ...t,
    latest: t.versions.toSorted((a, b) => b.version - a.version)[0],
    approved: t.versions.filter((v) => v.status === "approved").length,
  }));
  const sendable = enriched.filter((t) => t.approved > 0).length;
  const inReview = enriched.filter((t) => t.versions.some((v) => v.status === "in_review")).length;
  const drafts = enriched.filter((t) => t.latest?.status === "draft").length;
  const categories = [...new Set(templates.map((t) => t.category))].sort();

  const rows: DataRow[] = enriched.map((t) => ({
    id: t.id,
    search: `${t.name} ${categoryLabel(t.category)} ${t.is_commercial ? "Commercial" : "Transactional"}`,
    facets: { category: t.category, kind: t.is_commercial ? "commercial" : "transactional", latest: t.latest?.status ?? "none" },
    sort: {
      name: t.name,
      category: categoryLabel(t.category),
      kind: t.is_commercial ? "Commercial" : "Transactional",
      approved: t.approved,
      count: t.versions.length,
      updated: t.updated_at,
    },
    export: { versions: t.latest ? `v${t.latest.version} ${humanise(t.latest.status)}` : null },
    cells: {
      name: (
        <div className="flex items-start gap-3">
          <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-200 text-foreground-light">
            <LayoutTemplateIcon className="size-4" />
          </span>
          <div className="min-w-0">
            <Link href={`/email/templates/${t.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
              {t.name}
            </Link>
            <div className="text-xs text-foreground-lighter">{t.is_commercial ? "Commercial" : "Transactional"}</div>
          </div>
        </div>
      ),
      category: <Badge variant="outline">{categoryLabel(t.category)}</Badge>,
      versions: (
        <div>
          {t.latest ? (
            <StatusBadge tone={toneForStatus(t.latest.status)}>
              v{t.latest.version} {humanise(t.latest.status)}
            </StatusBadge>
          ) : (
            <span className="text-xs text-foreground-lighter">No versions</span>
          )}
          <div className="mt-1 text-xs text-foreground-lighter">{t.approved} approved</div>
        </div>
      ),
      kind: <span className="text-xs">{t.is_commercial ? "Commercial" : "Transactional"}</span>,
      approved: <span className="tabular-nums">{n(t.approved)}</span>,
      count: <span className="tabular-nums">{n(t.versions.length)}</span>,
      updated: (
        <span className="text-xs">
          <DateTime value={t.updated_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Email Templates"
        description="Owner-supplied wording, versioned. Drafts are reviewed and approved; approved versions never change, and only they can be sent."
        actions={canManage ? <NewTemplateDialog organisationId={org.organisation_id} /> : null}
      >
        <StatCardGrid>
          <StatCard label="Templates" value={n(templates.length)} icon={LayoutTemplateIcon} tone="brand" hint={`${n(categories.length)} categories`} />
          <StatCard label="Ready to send" value={n(sendable)} icon={BadgeCheckIcon} tone="info" hint="With at least one approved version" />
          <StatCard
            label="In review"
            value={n(inReview)}
            icon={ScanEyeIcon}
            tone={inReview > 0 ? "warning" : "default"}
            hint="Waiting for an approver"
          />
          <StatCard label="Drafts" value={n(drafts)} icon={FilePenLineIcon} hint="Latest version still a draft" />
        </StatCardGrid>
      </PageHeader>
      <DataTable
        noun="templates"
        searchPlaceholder="Template name or category"
        columns={[
          { key: "name", header: "Template", sortable: true },
          { key: "category", header: "Category", sortable: true, hideBelow: "md" },
          { key: "kind", header: "Type", hidden: true },
          { key: "versions", header: "Versions", sortable: false },
          { key: "approved", header: "Approved versions", align: "right", format: "count", summary: "sum", hidden: true },
          { key: "count", header: "All versions", align: "right", format: "count", summary: "sum", hidden: true },
          { key: "updated", header: "Updated", sortable: true, hideBelow: "md", format: "date" },
        ]}
        facets={[
          { key: "category", label: "Category", allLabel: "Any category", options: categories.map((c) => ({ value: c, label: categoryLabel(c) })) },
          {
            key: "kind",
            label: "Type",
            allLabel: "Commercial and transactional",
            options: [
              { value: "commercial", label: "Commercial" },
              { value: "transactional", label: "Transactional" },
            ],
          },
          {
            key: "latest",
            label: "Latest version",
            allLabel: "Any latest version",
            options: ["draft", "in_review", "approved", "retired"].map((s) => ({ value: s, label: humanise(s) })),
          },
        ]}
        rows={rows}
        empty={
          <EmptyState
            icon={LayoutTemplateIcon}
            title="No templates yet"
            description="Create one and paste your approved wording."
            action={canManage ? <NewTemplateDialog organisationId={org.organisation_id} /> : null}
          />
        }
      />
    </>
  );
}
