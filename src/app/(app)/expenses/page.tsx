import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchExpenses } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Expenses" };

const PERIODS = [7, 30, 90] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function ExpensesPage(props: PageProps<"/expenses">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "costs.read")) return <AccessDenied permission="costs.read" />;
  const requested = Number(first((await props.searchParams).days));
  const days = (PERIODS as readonly number[]).includes(requested) ? requested : 30;
  const e = await fetchExpenses(await createClient(), org.organisation_id, days);
  const peak = Math.max(1, ...e.by_day.map((d) => d.amount_micros));

  return (
    <>
      <PageHeader
        title="Expenses"
        description="Operational costs recorded by the system (provider calls, AI usage, email). Costs are measured from each call, in AUD micro-dollars; simulated calls are recorded and labelled, not charged."
      />
      <nav aria-label="Period" className="flex flex-wrap gap-1">
        {PERIODS.map((p) => (
          <Link
            key={p}
            href={p === 30 ? "/expenses" : `/expenses?days=${p}`}
            aria-current={p === days ? "page" : undefined}
            className={cn("rounded-md px-3 py-1.5 text-sm", p === days ? "bg-surface-200 text-foreground" : "text-foreground-light hover:bg-surface-100")}
          >
            Last {p} days
          </Link>
        ))}
      </nav>
      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <CardDescription>Total, last {e.days} days</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{formatAudMicros(e.total_micros)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Of which simulated</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{formatAudMicros(e.synthetic_micros)}</CardTitle>
          </CardHeader>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>By category</CardTitle>
          </CardHeader>
          <CardContent>
            {e.by_category.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">No costs recorded in this period.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Events</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {e.by_category.map((c) => (
                    <TableRow key={`${c.category_key}-${c.synthetic}`}>
                      <TableCell>
                        {c.name} {c.synthetic ? <StatusBadge tone="info">Simulated</StatusBadge> : null}
                        {c.estimated_micros !== null && c.estimated_micros !== c.amount_micros ? (
                          <div className="text-xs text-foreground-lighter">Estimated {formatAudMicros(c.estimated_micros)}</div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{c.events}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudMicros(c.amount_micros)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>By provider</CardTitle>
          </CardHeader>
          <CardContent>
            {e.by_provider.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">No provider costs in this period.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Provider</TableHead>
                    <TableHead className="text-right">Events</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {e.by_provider.map((p) => (
                    <TableRow key={p.provider_key}>
                      <TableCell>{p.provider_key}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.events}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudMicros(p.amount_micros)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>By day</CardTitle>
          <CardDescription>Each bar is one day&apos;s recorded cost.</CardDescription>
        </CardHeader>
        <CardContent>
          {e.by_day.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No costs recorded in this period.</p>
          ) : (
            <ul className="space-y-1">
              {e.by_day.map((d) => (
                <li key={d.day} className="grid grid-cols-[6rem_1fr_7rem] items-center gap-3 text-xs">
                  <span className="tabular-nums text-foreground-light">{d.day}</span>
                  <span className="h-2 rounded-sm bg-surface-200" aria-hidden>
                    <span className="block h-2 rounded-sm bg-brand-button" style={{ width: `${Math.max(1, (d.amount_micros / peak) * 100)}%` }} />
                  </span>
                  <span className="text-right tabular-nums">{formatAudMicros(d.amount_micros)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}
