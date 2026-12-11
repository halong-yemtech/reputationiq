import { PencilIcon, PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { ActivateModelButton, ScoringModelForm } from "@/components/opportunities/scoring-model-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
  const models = await fetchScoringModels(client, org.organisation_id);
  const names = await fetchProfileNames(
    client,
    models.flatMap((m) => [m.created_by, m.activated_by].filter((x): x is string => Boolean(x))),
  );
  const active = models.find((m) => m.status === "active");
  const activeConfig = active ? scoringConfigSchema.safeParse(active.config) : null;
  const config = activeConfig?.success ? activeConfig.data : null;
  const canManage = can(org, "scoring.manage");

  // ?edit=<draft id> or ?new=1 opens the editor.
  const raw = await props.searchParams;
  const editId = first(raw.edit);
  const editing = canManage && editId && isUuid(editId) ? models.find((m) => m.id === editId && m.status === "draft") : undefined;
  const editingConfig = editing ? scoringConfigSchema.safeParse(editing.config) : null;
  const creating = canManage && first(raw.new) === "1";

  return (
    <>
      <PageHeader
        title="Scoring Models"
        description="Versioned weights, priors and planning assumptions for opportunity scoring. One version is active; drafts can be edited, and versions that have been active are kept unchanged for history."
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

      {creating || editing ? (
        <Card>
          <CardHeader>
            <CardTitle>{editing ? `Edit draft version ${editing.version}` : "New draft version"}</CardTitle>
            <CardDescription>
              {editing ? "Drafts change nothing until activated." : "Prefilled from the active version. Saving creates a draft; nothing changes until it is activated."}
            </CardDescription>
          </CardHeader>
          <CardContent>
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
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Versions</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Version</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Activated</TableHead>
                {canManage ? <TableHead className="sr-only">Actions</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {models.map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="tabular-nums">v{m.version}</TableCell>
                  <TableCell className="max-w-80 whitespace-normal">
                    {m.name}
                    {m.description ? <div className="text-xs text-foreground-lighter">{m.description}</div> : null}
                  </TableCell>
                  <TableCell>
                    <StatusBadge tone={toneForStatus(m.status)}>{humanise(m.status)}</StatusBadge>
                  </TableCell>
                  <TableCell className="text-xs">
                    <DateTime value={m.created_at} />
                    <div className="text-foreground-lighter">{m.created_by ? (names.get(m.created_by) ?? "A member") : "Seeded"}</div>
                  </TableCell>
                  <TableCell className="text-xs">
                    {m.activated_at ? <DateTime value={m.activated_at} /> : "—"}
                    {m.activated_by ? <div className="text-foreground-lighter">{names.get(m.activated_by) ?? "A member"}</div> : null}
                  </TableCell>
                  {canManage ? (
                    <TableCell className="text-right">
                      {m.status === "draft" ? (
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="ghost" asChild>
                            <Link href={`/opportunities/scoring?edit=${m.id}`}>
                              <PencilIcon /> Edit
                            </Link>
                          </Button>
                          <ActivateModelButton modelId={m.id} version={m.version} />
                        </div>
                      ) : null}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {active && config ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Active weights (v{active.version})</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableBody>
                  {SCORE_COMPONENTS.map((c) => (
                    <TableRow key={c}>
                      <TableCell>{SCORE_COMPONENT_LABELS[c]}</TableCell>
                      <TableCell className="text-right tabular-nums">{config.weights[c]}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Active assumptions (v{active.version})</CardTitle>
              <CardDescription>
                Planning figures for ranking only. Prices and terms are never set by scoring or AI.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <dl className="space-y-1">
                <div className="flex justify-between gap-4">
                  <dt className="text-foreground-light">Planning price per successful case</dt>
                  <dd className="tabular-nums">{formatAudCents(config.economics.price_per_case_cents)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-foreground-light">Labour rate per hour</dt>
                  <dd className="tabular-nums">{formatAudMicros(config.economics.labour_rate_micros_per_hour)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-foreground-light">Shrinkage strength</dt>
                  <dd className="tabular-nums">{config.shrinkage_strength}</dd>
                </div>
              </dl>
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
              <Link href="/analytics/probabilities" className="text-brand-link hover:underline">
                Current estimates
              </Link>
            </CardContent>
          </Card>
        </div>
      ) : null}
    </>
  );
}
