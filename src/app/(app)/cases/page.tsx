import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatAud } from "@/lib/commercial/pricing";
import { CASE_VIEWS, fetchReviewCases, type CaseView } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Review Cases" };

const VIEW_COPY: Record<CaseView, { label: string; title: string; description: string }> = {
  open: {
    label: "Open",
    title: "Review Cases",
    description:
      "One case per agreed review. Every case needs verified authority, evidence checked by a second person, and approval by someone other than its preparer before anyone reports it.",
  },
  preparation: {
    label: "Preparation",
    title: "Review Cases: preparation",
    description: "Cases waiting for authority, evidence or verification.",
  },
  reporting: {
    label: "Reporting queue",
    title: "Reporting Queue",
    description:
      "Approved cases waiting for a person to submit them through Google's official channel. Each case is submitted by hand and confirmed one at a time; there is a daily limit and no bulk submission.",
  },
  monitoring: {
    label: "Monitoring",
    title: "Outcome Monitoring",
    description:
      "Submitted cases checked at the agreed intervals through the licensed provider. A review missing from a check is only ever \"temporarily unavailable\" or \"removal suspected\": a person verifies every removal.",
  },
  appeals: {
    label: "Appeals",
    title: "Appeals",
    description: "Cases Google declined. Appeal only where new evidence or a clear policy reason supports it.",
  },
  successful: {
    label: "Successful",
    title: "Review Cases: successful",
    description: "Removals verified by official decision or the agreed method. These are monitored for reappearance.",
  },
  closed: { label: "Closed", title: "Review Cases: closed", description: "Closed and ineligible cases." },
  all: { label: "All", title: "Review Cases: all", description: "Every case." },
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function CasesPage(props: PageProps<"/cases">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "cases.read")) return <AccessDenied permission="cases.read" />;
  const raw = await props.searchParams;
  const param = first(raw.view);
  const view: CaseView = (CASE_VIEWS as readonly string[]).includes(param ?? "") ? (param as CaseView) : "open";
  const rows = await fetchReviewCases(await createClient(), org.organisation_id, view);
  const copy = VIEW_COPY[view];

  return (
    <>
      <PageHeader title={copy.title} description={copy.description} />
      <nav aria-label="Case views" className="flex flex-wrap gap-1">
        {CASE_VIEWS.map((v) => (
          <Link
            key={v}
            href={v === "open" ? "/cases" : `/cases?view=${v}`}
            aria-current={v === view ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm",
              v === view ? "bg-surface-200 text-foreground" : "text-foreground-light hover:bg-surface-100",
            )}
          >
            {VIEW_COPY[v].label}
          </Link>
        ))}
        <Link href="/cases/evidence" className="rounded-md px-3 py-1.5 text-sm text-foreground-light hover:bg-surface-100">
          Evidence
        </Link>
      </nav>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">
              No cases here. Cases open automatically when a customer accepts an agreement.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Case</TableHead>
                  <TableHead>Business</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Policy</TableHead>
                  <TableHead className="text-right">Fee (ex GST)</TableHead>
                  <TableHead>Last check</TableHead>
                  <TableHead>Next check</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <Link href={`/cases/${c.id}`} className="text-brand-link hover:underline">
                        C-{c.case_number}
                      </Link>{" "}
                      <SyntheticBadge synthetic={c.is_synthetic} />
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">{c.business.display_name}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
                        {c.pending_evidence > 0 ? (
                          <StatusBadge tone="warning">{c.pending_evidence} evidence to verify</StatusBadge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">{c.policy_key ? humanise(c.policy_key) : "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAud(c.unit_price_cents)}</TableCell>
                    <TableCell className="text-xs">
                      {c.last_check_at ? (
                        <>
                          {humanise(c.last_check_status ?? "unknown")} · <DateTime value={c.last_check_at} />
                        </>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-xs">{c.next_check_at ? <DateTime value={c.next_check_at} /> : "—"}</TableCell>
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
