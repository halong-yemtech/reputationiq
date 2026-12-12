import {
  CalculatorIcon,
  FilePlusIcon,
  LayersIcon,
  PencilIcon,
  PlusIcon,
  SigmaIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard } from "@/components/common/charts";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { BreakdownTable } from "@/components/commercial/breakdown-table";
import { ActivateModelButton, ScoringModelForm } from "@/components/opportunities/scoring-model-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchProfileNames, fetchScoringModels } from "@/lib/data/queries";
import {
  DEFAULT_SCORING_CONFIG,
  SCORE_COMPONENT_LABELS,
  SCORE_COMPONENTS,
  scoringConfigSchema,
} from "@/lib/intelligence/scoring";
import { PROBABILITY_STAGES } from "@/lib/intelligence/stages";
import { formatAudCents, formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Scoring Models" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function ScoringModelsPage(props: PageProps<"/opportunities/scoring">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read") && !can(org, "analytics.read")) {
    return <AccessDenied permission="opportunities.read" />;
  }
  const client = await createClient();
  const [models, raw] = await Promise.all([fetchScoringModels(client, org.organisation_id), props.searchParams]);
  const names = await fetchProfileNames(
    client,
    models.flatMap((m) => [m.created_by, m.activated_by].filter((x): x is string => Boolean(x))),
  );
  const active = models.find((m) => m.status === "active");
  const activeConfig = active ? scoringConfigSchema.safeParse(active.config) : null;
  const config = activeConfig?.success ? activeConfig.data : null;
  const canManage = can(org, "scoring.manage");
  const drafts = models.filter((m) => m.status === "draft").length;

  // ?edit=<draft id> or ?new=1 opens the editor.
  const editId = first(raw.edit);
  const editing = canManage && editId && isUuid(editId) ? models.find((m) => m.id === editId && m.status === "draft") : undefined;
  const editingConfig = editing ? scoringConfigSchema.safeParse(editing.config) : null;
  const creating = canManage && first(raw.new) === "1";

  const weightItems = config
    ? (() => {
        const total = SCORE_COMPONENTS.reduce((s, c) => s + config.weights[c], 0);
        return SCORE_COMPONENTS.map((c) => ({
          label: SCORE_COMPONENT_LABELS[c],
          value: config.weights[c],
          hint: total > 0 ? `${Math.round((100 * config.weights[c]) / total)}%` : undefined,
        }));
      })()
    : [];

  const author = (id: string | null, fallback: string) => (id ? (names.get(id) ?? "A member") : fallback);
  const versionRows: DataRow[] = models.map((m) => ({
    id: m.id,
    search: `v${m.version} ${m.name} ${m.description ?? ""} ${humanise(m.status)} ${author(m.created_by, "Seeded")} ${m.activated_by ? author(m.activated_by, "") : ""}`,
    facets: { status: m.status },
    sort: {
      version: m.version,
      name: m.name,
      status: m.status,
      created: m.created_at,
      createdBy: author(m.created_by, "Seeded"),
      activated: m.activated_at,
      activatedBy: m.activated_by ? author(m.activated_by, "") : null,
      retired: m.retired_at,
    },
    export: { version: `v${m.version}`, status: humanise(m.status) },
    cells: {
      version: <span className="font-medium tabular-nums">v{m.version}</span>,
      name: (
        <div className="max-w-80 whitespace-normal">
          <span className="text-foreground">{m.name}</span>
          {m.description ? <div className="text-xs text-foreground-lighter">{m.description}</div> : null}
        </div>
      ),
      status: <StatusBadge tone={toneForStatus(m.status)}>{humanise(m.status)}</StatusBadge>,
      created: (
        <div className="text-xs">
          <DateTime value={m.created_at} />
          <div className="text-foreground-lighter">{author(m.created_by, "Seeded")}</div>
        </div>
      ),
      createdBy: author(m.created_by, "Seeded"),
      activated: (
        <div className="text-xs">
          {m.activated_at ? <DateTime value={m.activated_at} /> : "—"}
          {m.activated_by ? <div className="text-foreground-lighter">{author(m.activated_by, "")}</div> : null}
        </div>
      ),
      activatedBy: m.activated_by ? author(m.activated_by, "") : null,
      retired: m.retired_at ? <DateTime value={m.retired_at} /> : null,
      actions:
        canManage && m.status === "draft" ? (
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" asChild>
              <Link href={`/opportunities/scoring?edit=${m.id}`}>
                <PencilIcon /> Edit
              </Link>
            </Button>
            <ActivateModelButton modelId={m.id} version={m.version} />
          </div>
        ) : null,
    },
  }));

  return (
    <>
      <div className="space-y-3">
        <BackLink href="/opportunities">Potential Opportunities</BackLink>
        <PageHeader
          title="Scoring Models"
          icon={SlidersHorizontalIcon}
          description="Versioned weights, priors and planning assumptions for opportunity scoring. One version is active; drafts can be edited, and versions that have been active are kept unchanged for history."
          meta={
            <>
              {active ? (
                <StatusBadge tone="ok">Active: v{active.version}</StatusBadge>
              ) : (
                <StatusBadge tone="warning">No active version</StatusBadge>
              )}
              <Badge variant="outline">
                {models.length} version{models.length === 1 ? "" : "s"}
                {drafts > 0 ? ` · ${drafts} draft${drafts === 1 ? "" : "s"}` : ""}
              </Badge>
            </>
          }
          actions={
            canManage && !creating && !editing ? (
              <Button asChild>
                <Link href="/opportunities/scoring?new=1">
                  <PlusIcon /> New version
                </Link>
              </Button>
            ) : null
          }
        />
      </div>

      {creating || editing ? (
        <SectionCard
          title={editing ? `Edit draft version ${editing.version}` : "New draft version"}
          icon={editing ? PencilIcon : FilePlusIcon}
          description={
            editing
              ? "Drafts change nothing until activated."
              : "Prefilled from the active version. Saving creates a draft; nothing changes until it is activated."
          }
        >
          <ScoringModelForm
            organisationId={org.organisation_id}
            initial={
              editing
                ? {
                    modelId: editing.id,
                    name: editing.name,
                    description: editing.description,
                    config: editingConfig?.success ? editingConfig.data : DEFAULT_SCORING_CONFIG,
                  }
                : {
                    name: active ? `${active.name} (revised)` : "Scoring model",
                    description: null,
                    config: config ?? DEFAULT_SCORING_CONFIG,
                  }
            }
          />
        </SectionCard>
      ) : null}

      <section className="space-y-3">
        <SectionHeading title="Versions" description="Drafts can be edited and activated; versions that have been active are kept unchanged." />
        <DataTable
          noun="versions"
          searchPlaceholder="Version, name or description"
          columns={[
            { key: "version", header: "Version" },
            { key: "name", header: "Name" },
            { key: "status", header: "Status" },
            { key: "created", header: "Created", format: "date", hideBelow: "md" },
            { key: "createdBy", header: "Created by", hidden: true },
            { key: "activated", header: "Activated", format: "date", hideBelow: "md" },
            { key: "activatedBy", header: "Activated by", hidden: true },
            { key: "retired", header: "Retired", format: "date", hidden: true },
            ...(canManage ? [{ key: "actions", header: "Actions", srOnlyHeader: true, align: "right" as const }] : []),
          ]}
          facets={[
            {
              key: "status",
              label: "Status",
              allLabel: "Any status",
              options: [...new Set(models.map((m) => m.status))].sort().map((v) => ({ value: v, label: humanise(v) })),
            },
          ]}
          rows={versionRows}
          defaultSort={{ key: "version", dir: "desc" }}
          empty={
            <EmptyState
              icon={LayersIcon}
              title="No scoring models yet"
              description="Create a version to set the weights and assumptions used to rank opportunities."
            />
          }
        />
      </section>

      {active && config ? (
        <div className="grid gap-4 lg:grid-cols-2 lg:gap-6">
          <ChartCard
            title={`Active weights (v${active.version})`}
            description="How much each component counts towards the score, with its share of the total weight."
            table={<BreakdownTable label="Component" rows={weightItems} valueHeader="Weight" />}
          >
            <BarList items={weightItems} />
          </ChartCard>
          <SectionCard
            title={`Active assumptions (v${active.version})`}
            icon={CalculatorIcon}
            description="Planning figures for ranking only. Prices and terms are never set by scoring or AI."
            actions={
              <Button variant="ghost" size="sm" asChild>
                <Link href="/analytics/probabilities">
                  <SigmaIcon /> Current estimates
                </Link>
              </Button>
            }
          >
            <div className="space-y-5">
              <DetailGrid>
                <DetailItem label="Planning price per successful case">
                  <span className="tabular-nums">{formatAudCents(config.economics.price_per_case_cents)}</span>
                </DetailItem>
                <DetailItem label="Labour rate per hour">
                  <span className="tabular-nums">{formatAudMicros(config.economics.labour_rate_micros_per_hour)}</span>
                </DetailItem>
                <DetailItem label="Shrinkage strength">
                  <span className="tabular-nums">{config.shrinkage_strength}</span>
                </DetailItem>
              </DetailGrid>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Stage prior</TableHead>
                    <TableHead className="text-right">α</TableHead>
                    <TableHead className="text-right">β</TableHead>
                    <TableHead className="text-right">Mean</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {PROBABILITY_STAGES.map((s) => {
                    const p = config.priors[s.key];
                    return (
                      <TableRow key={s.key}>
                        <TableCell>{s.label}</TableCell>
                        <TableCell className="text-right tabular-nums">{p.alpha}</TableCell>
                        <TableCell className="text-right tabular-nums">{p.beta}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {((100 * p.alpha) / (p.alpha + p.beta)).toFixed(0)}%
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </SectionCard>
        </div>
      ) : null}
    </>
  );
}
