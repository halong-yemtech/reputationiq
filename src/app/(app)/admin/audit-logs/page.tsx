import { LockKeyholeIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { AuditLogTable } from "@/components/admin/audit-log-table";
import { AccessDenied } from "@/components/common/access-denied";
import {
  ListAnalysis,
  ListStatistics,
  ListStatisticsSkeleton,
  loadListStatistics,
  preloadListStatistics,
} from "@/components/common/list-statistics";
import { ListToolbar, type ToolbarFilter } from "@/components/common/list-toolbar";
import { FillPage } from "@/components/common/list-panel";
import { PageHeader } from "@/components/common/page-header";
import { ToolbarSkeleton } from "@/components/common/skeletons";
import { StatusBadge, humanise } from "@/components/common/status-badge";
import { fetchAuditLogs, fetchStaffNames, statBuckets, type AuditFilters } from "@/lib/data/queries";
import { ACTOR_TYPES } from "@/lib/events/envelope";
import { createClient } from "@/lib/supabase/server";
import { auditFiltersSchema } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Audit Logs" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function AuditLogsPage(props: PageProps<"/admin/audit-logs">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "audit.read")) return <AccessDenied permission="audit.read" />;

  const raw = await props.searchParams;
  const parsed = auditFiltersSchema.parse({
    action: first(raw.action),
    entity_type: first(raw.entity_type),
    actor_type: first(raw.actor_type),
    dir: first(raw.dir),
  });
  const filters: AuditFilters = Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== undefined));
  const filtering = Boolean(filters.action || filters.entity_type || filters.actor_type);

  preloadListStatistics("audit", org.organisation_id, {});
  preloadListStatistics("audit", org.organisation_id, {
    action: filters.action,
    entity_type: filters.entity_type,
    actor_type: filters.actor_type,
  });
  const supabase = await createClient();
  const [rows, names] = await Promise.all([
    fetchAuditLogs(supabase, org.organisation_id, undefined, filters),
    fetchStaffNames(supabase).catch(() => new Map<string, string>()),
  ]);
  return (
    <FillPage>
      <PageHeader
        title="Audit Logs"
        description="Append-only record of every privileged change: who, when, why, and the before and after state. The database rejects edits and deletions."
        meta={
          <StatusBadge tone="ok">
            <LockKeyholeIcon aria-hidden />
            Append-only
          </StatusBadge>
        }
        actions={
          <Suspense key={JSON.stringify([filters.action, filters.entity_type, filters.actor_type])} fallback={null}>
            <ListAnalysis list="audit" orgId={org.organisation_id} filtered={filtering} filters={{ action: filters.action, entity_type: filters.entity_type, actor_type: filters.actor_type }} />
          </Suspense>
        }
      >
        <Suspense key={JSON.stringify([filters.action, filters.entity_type, filters.actor_type])} fallback={<ListStatisticsSkeleton variant="hero" />}>
          <ListStatistics list="audit" orgId={org.organisation_id} filtered={filtering} filters={{ action: filters.action, entity_type: filters.entity_type, actor_type: filters.actor_type }} variant="hero" />
        </Suspense>
      </PageHeader>
      <AuditLogTable
        organisationId={org.organisation_id}
        initialRows={rows}
        actorNames={Object.fromEntries(names)}
        filters={filters}
        toolbar={
          <Suspense fallback={<ToolbarSkeleton />}>
            <AuditToolbar orgId={org.organisation_id} selected={filters} />
          </Suspense>
        }
      />
    </FillPage>
  );
}

/**
 * Actions and record types are open-ended, so their filter choices come from
 * the log itself (its newest 50,000 entries). If that cannot be read, only the
 * fixed filters are offered.
 */
async function AuditToolbar({ orgId, selected }: { orgId: string; selected: AuditFilters }) {
  let actions: string[] = [];
  let entities: string[] = [];
  try {
    const stats = await loadListStatistics("audit", orgId, {});
    actions = statBuckets(stats, "by_action").map((b) => b.key);
    entities = statBuckets(stats, "by_entity_type").map((b) => b.key);
  } catch {
    // Fall back to the fixed filters below.
  }
  // A filter chosen from a link stays selectable even if it is not among the newest entries.
  if (selected.action && !actions.includes(selected.action)) actions.push(selected.action);
  if (selected.entity_type && !entities.includes(selected.entity_type)) entities.push(selected.entity_type);

  const filters: ToolbarFilter[] = [];
  if (actions.length > 0) {
    filters.push({
      param: "action",
      label: "Action",
      allLabel: "All actions",
      className: "w-56",
      options: [...actions].sort().map((a) => ({ value: a, label: a })),
    });
  }
  if (entities.length > 0) {
    filters.push({
      param: "entity_type",
      label: "Record type",
      allLabel: "All record types",
      options: [...entities].sort().map((e) => ({ value: e, label: e === "organisation" ? "Company" : humanise(e) })),
    });
  }
  filters.push(
    { param: "actor_type", label: "Actor", allLabel: "Any actor", options: ACTOR_TYPES.map((a) => ({ value: a, label: humanise(a) })) },
    {
      param: "dir",
      label: "Order",
      allLabel: "Newest first",
      defaultValue: "desc",
      options: [
        { value: "desc", label: "Newest first" },
        { value: "asc", label: "Oldest first" },
      ],
    },
  );
  return <ListToolbar searchParam={null} filters={filters} />;
}
