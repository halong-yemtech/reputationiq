import { ClockIcon, MegaphoneIcon, PauseCircleIcon, PlusIcon, SendIcon, SendHorizontalIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { fetchEmailCampaigns } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Campaigns" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function CampaignsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.read")) return <AccessDenied permission="campaigns.read" />;
  const campaigns = await fetchEmailCampaigns(await createClient(), org.organisation_id);
  const canManage = can(org, "campaigns.manage");

  const count = (status: string) => campaigns.filter((c) => c.status === status).length;
  const active = count("active");
  const pending = count("pending_approval");
  const paused = count("paused");
  const dailyCapacity = campaigns.filter((c) => c.status === "active").reduce((s, c) => s + c.daily_send_limit, 0);
  const programmes = campaigns.filter((c) => c.kind === "programme").length;
  const kindLabel = (kind: string) => (kind === "programme" ? "Programme" : "Sequence");
  const statuses = [...new Set(campaigns.map((c) => c.status))].sort();
  const pauseReasons = [...new Set(campaigns.map((c) => c.pause_reason).filter((r): r is string => Boolean(r)))].sort();

  const rows: DataRow[] = campaigns.map((c) => ({
    id: c.id,
    search: `${c.name} ${c.description ?? ""} ${humanise(c.status)} ${c.pause_reason ? humanise(c.pause_reason) : ""} ${kindLabel(c.kind)}`,
    facets: { status: c.status, pause: c.pause_reason, kind: c.kind },
    sort: { name: c.name, kind: c.kind, status: c.status, limit: c.daily_send_limit, budget: c.budget_micros, created: c.created_at },
    export: { status: humanise(c.status), kind: kindLabel(c.kind) },
    cells: {
      name: (
        <div className="max-w-80 whitespace-normal">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/email/campaigns/${c.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
              {c.name}
            </Link>
          </div>
          {c.description ? <div className="line-clamp-1 text-xs text-foreground-lighter">{c.description}</div> : null}
        </div>
      ),
      kind: (
        <div>
          <span className="text-foreground-light">{kindLabel(c.kind)}</span>
          {c.kind === "programme" && c.current_cycle > 0 ? (
            <div className="text-xs text-foreground-lighter">Cycle {c.current_cycle}</div>
          ) : null}
        </div>
      ),
      status: (
        <div>
          <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
          {c.pause_reason ? <div className="mt-1 text-xs text-foreground-lighter">{humanise(c.pause_reason)}</div> : null}
        </div>
      ),
      limit: <span className="tabular-nums">{n(c.daily_send_limit)}</span>,
      budget: <span className="tabular-nums">{formatAudMicros(c.budget_micros)}</span>,
      created: (
        <span className="text-xs">
          <DateTime value={c.created_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Sequences to qualified leads, and programmes that email every business once per cycle at a volume that rises only while delivery is healthy. The first activation needs a second person's approval; any material change needs it again."
        actions={
          canManage ? (
            <Button asChild>
              <Link href="/email/campaigns/new">
                <PlusIcon /> New campaign
              </Link>
            </Button>
          ) : null
        }
      >
        <StatCardGrid>
          <StatCard
            label="Campaigns"
            value={n(campaigns.length)}
            icon={MegaphoneIcon}
            tone="brand"
            hint={`${n(count("draft"))} in draft · ${n(programmes)} programme${programmes === 1 ? "" : "s"}`}
          />
          <StatCard
            label="Active"
            value={n(active)}
            icon={SendIcon}
            tone="info"
            hint={`Up to ${n(dailyCapacity)} emails a day`}
            href="/email/queue"
          />
          <StatCard
            label="Awaiting approval"
            value={n(pending)}
            icon={ClockIcon}
            tone={pending > 0 ? "warning" : "default"}
            hint="Needs an administrator"
          />
          <StatCard
            label="Paused"
            value={n(paused)}
            icon={PauseCircleIcon}
            tone={paused > 0 ? "warning" : "default"}
            hint="Resuming needs the approval to still match"
          />
        </StatCardGrid>
      </PageHeader>
      <DataTable
        noun="campaigns"
        searchPlaceholder="Campaign name or description"
        columns={[
          { key: "name", header: "Campaign", sortable: true },
          { key: "kind", header: "Kind", sortable: true },
          { key: "status", header: "Status", sortable: true },
          { key: "limit", header: "Daily limit or ceiling", align: "right", sortable: true, hideBelow: "md", format: "count", summary: "sum" },
          { key: "budget", header: "Budget", align: "right", sortable: true, format: "aud_micros", summary: "sum" },
          { key: "created", header: "Created", sortable: true, hideBelow: "md", format: "date" },
        ]}
        facets={[
          {
            key: "kind",
            label: "Kind",
            allLabel: "Any kind",
            options: [
              { value: "sequence", label: "Sequence" },
              { value: "programme", label: "Programme" },
            ],
          },
          { key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) },
          ...(pauseReasons.length > 0
            ? [{ key: "pause", label: "Pause reason", allLabel: "Any pause reason", options: pauseReasons.map((r) => ({ value: r, label: humanise(r) })) }]
            : []),
        ]}
        rows={rows}
        defaultSort={{ key: "created", dir: "desc" }}
        empty={
          <EmptyState
            icon={SendHorizontalIcon}
            title="No campaigns yet"
            description="Create a campaign from approved templates. Nothing is sent until it is approved and activated."
            action={
              canManage ? (
                <Button variant="outline" asChild>
                  <Link href="/email/campaigns/new">
                    <PlusIcon /> New campaign
                  </Link>
                </Button>
              ) : null
            }
          />
        }
      />
    </>
  );
}
