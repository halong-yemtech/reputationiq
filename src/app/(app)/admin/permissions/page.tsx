import { CheckIcon, KeyRoundIcon, LayersIcon, MinusIcon, ShieldAlertIcon, ShieldCheckIcon, UsersIcon } from "lucide-react";
import type { Metadata } from "next";
import { permissionDescription, permissionLabel } from "@/lib/auth/permissions";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise } from "@/components/common/status-badge";
import { fetchRolePermissionMatrix } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Permissions" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function PermissionsPage() {
  const session = await requireOrganisation();
  if (!can(session.active, "members.read")) return <AccessDenied permission="members.read" />;
  const matrix = await fetchRolePermissionMatrix(await createClient());
  const granted = new Set(matrix.grants.map((g) => `${g.role_key}:${g.permission_key}`));
  const sensitive = matrix.permissions.filter((p) => p.is_sensitive).length;
  const categories = [...new Set(matrix.permissions.map((p) => p.category))].sort();
  const grantsFor = (roleKey: string) => matrix.permissions.filter((p) => granted.has(`${roleKey}:${p.key}`)).length;

  const rows: DataRow[] = matrix.permissions.map((p) => {
    const holders = matrix.roles.filter((r) => granted.has(`${r.key}:${p.key}`));
    return {
      id: p.key,
      search: `${p.key} ${permissionLabel(p.key)} ${permissionDescription(p.description)} ${p.category} ${humanise(p.category)}`,
      facets: { category: p.category, sensitivity: p.is_sensitive ? "sensitive" : "standard" },
      sort: {
        permission: p.key,
        category: p.category,
        roles: holders.length,
        ...Object.fromEntries(matrix.roles.map((r) => [`role:${r.key}`, granted.has(`${r.key}:${p.key}`) ? 1 : 0])),
      },
      export: {
        permission: `${permissionLabel(p.key)} (${p.key})`,
        category: humanise(p.category),
        ...Object.fromEntries(matrix.roles.map((r) => [`role:${r.key}`, granted.has(`${r.key}:${p.key}`) ? "Granted" : "Not granted"])),
      },
      cells: {
        category: humanise(p.category),
        roles: <span className="tabular-nums">{n(holders.length)}</span>,
        permission: (
          <div className="max-w-96 whitespace-normal">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-medium text-foreground">{permissionLabel(p.key)}</span>
              <span className="font-mono text-[11px] text-foreground-lighter">{p.key}</span>
              {p.is_sensitive ? <StatusBadge tone="warning">Sensitive</StatusBadge> : null}
            </div>
            <div className="text-xs text-foreground-lighter">{permissionDescription(p.description)}</div>
          </div>
        ),
        ...Object.fromEntries(
          matrix.roles.map((r) => [
            `role:${r.key}`,
            granted.has(`${r.key}:${p.key}`) ? (
              <CheckIcon className="mx-auto size-4 text-brand-link" aria-label="Granted" />
            ) : (
              <MinusIcon className="mx-auto size-4 text-foreground-muted" aria-label="Not granted" />
            ),
          ]),
        ),
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Permissions"
        description="What each role can do, read from the database that enforces it. Roles are defined in migrations, so changes are reviewed like code."
      >
        <StatCardGrid>
          <StatCard label="Roles" value={n(matrix.roles.length)} icon={UsersIcon} tone="brand" />
          <StatCard label="Permissions" value={n(matrix.permissions.length)} icon={KeyRoundIcon} hint={`${n(categories.length)} categories`} />
          <StatCard
            label="Sensitive permissions"
            value={n(sensitive)}
            icon={ShieldAlertIcon}
            tone={sensitive > 0 ? "warning" : "default"}
          />
          <StatCard label="Grants" value={n(granted.size)} icon={ShieldCheckIcon} hint="Role and permission pairs" />
        </StatCardGrid>
      </PageHeader>


      <SectionCard title="Roles" icon={LayersIcon} description="Highest rank first, with how many permissions each role holds.">
        {matrix.roles.length === 0 ? (
          <EmptyState icon={UsersIcon} title="No roles defined" className="py-8" />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {matrix.roles.map((r) => (
              <li key={r.key} className="flex gap-3 rounded-lg border bg-surface-100 p-3">
                <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-card text-foreground-lighter shadow-card">
                  <UsersIcon className="size-4" />
                </span>
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{r.name}</span>
                    <span className="text-xs text-foreground-lighter tabular-nums">Rank {r.rank}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-foreground-lighter">{r.description}</p>
                  <p className="text-xs font-medium text-foreground-light tabular-nums">
                    {n(grantsFor(r.key))} of {n(matrix.permissions.length)} permissions
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <DataTable
        noun="permissions"
        searchPlaceholder="Permission or description"
        pageSize={50}
        columns={[
          { key: "permission", header: "Permission" },
          { key: "category", header: "Category", hidden: true },
          { key: "roles", header: "Roles granted", align: "right", format: "count", summary: "sum", hidden: true },
          ...matrix.roles.map((r) => ({ key: `role:${r.key}`, header: r.name, align: "center" as const })),
        ]}
        facets={[
          { key: "category", label: "Category", allLabel: "All categories", options: categories.map((c) => ({ value: c, label: humanise(c) })) },
          {
            key: "sensitivity",
            label: "Sensitivity",
            allLabel: "Sensitive and standard",
            options: [
              { value: "sensitive", label: "Sensitive only" },
              { value: "standard", label: "Standard only" },
            ],
          },
        ]}
        rows={rows}
        defaultSort={{ key: "permission", dir: "asc" }}
        empty={<EmptyState icon={KeyRoundIcon} title="No permissions defined" />}
      />
    </>
  );
}
