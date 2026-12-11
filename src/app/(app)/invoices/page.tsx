import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchInvoices, OPEN_INVOICE_STATUSES } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Invoices" };

const VIEWS = {
  open: { label: "Open", statuses: OPEN_INVOICE_STATUSES },
  draft: { label: "Drafts", statuses: ["draft"] },
  overdue: { label: "Overdue", statuses: ["overdue"] },
  disputed: { label: "Disputed", statuses: ["disputed"] },
  paid: { label: "Paid", statuses: ["paid"] },
  closed: { label: "Cancelled and written off", statuses: ["cancelled", "written_off"] },
  all: { label: "All", statuses: [] },
} as const satisfies Record<string, { label: string; statuses: readonly string[] }>;
type View = keyof typeof VIEWS;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function InvoicesPage(props: PageProps<"/invoices">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "invoices.read")) return <AccessDenied permission="invoices.read" />;
  const param = first((await props.searchParams).view) ?? "open";
  const view: View = param in VIEWS ? (param as View) : "open";
  const rows = await fetchInvoices(await createClient(), org.organisation_id, VIEWS[view].statuses);

  return (
    <>
      <PageHeader
        title="Invoices"
        description="One invoice per agreement and billing cycle, drafted automatically when a removal is verified. Issuing numbers the invoice, freezes the approved bank details onto it and emails it from an approved template. Invoices are paid only from bank statement evidence."
      />
      <nav aria-label="Invoice views" className="flex flex-wrap gap-1">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <Link
            key={v}
            href={v === "open" ? "/invoices" : `/invoices?view=${v}`}
            aria-current={v === view ? "page" : undefined}
            className={cn("rounded-md px-3 py-1.5 text-sm", v === view ? "bg-surface-200 text-foreground" : "text-foreground-light hover:bg-surface-100")}
          >
            {VIEWS[v].label}
          </Link>
        ))}
      </nav>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No invoices here.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Invoice</TableHead>
                  <TableHead>Client</TableHead>
                  <TableHead>Issued</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">Outstanding</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell>
                      <Link href={`/invoices/${i.id}`} className="text-brand-link hover:underline">
                        {i.number_label ?? "Draft"}
                      </Link>{" "}
                      <SyntheticBadge synthetic={i.is_synthetic} />
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">{i.business_name}</TableCell>
                    <TableCell className="text-xs tabular-nums">{i.issue_date ?? "—"}</TableCell>
                    <TableCell className="text-xs tabular-nums">{i.due_date ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudCents(i.total_cents)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {i.status === "cancelled" || i.status === "draft" ? "—" : formatAudCents(i.total_cents - i.paid_cents)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>
                        {i.reminders_paused ? <StatusBadge tone="neutral">Reminders paused</StatusBadge> : null}
                        {i.payment_arrangement ? <StatusBadge tone="info">Arrangement</StatusBadge> : null}
                      </div>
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
