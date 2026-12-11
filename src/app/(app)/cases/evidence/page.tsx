import type { Metadata } from "next";
import Link from "next/link";
import { EvidenceReviewActions } from "@/components/cases/case-actions";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchCaseEvidence, fetchProfileNames } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Evidence Management" };

const STATUSES = ["pending", "verified", "rejected"] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function EvidencePage(props: PageProps<"/cases/evidence">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "cases.read")) return <AccessDenied permission="cases.read" />;
  const raw = await props.searchParams;
  const param = first(raw.status);
  const status = (STATUSES as readonly string[]).includes(param ?? "") ? (param as (typeof STATUSES)[number]) : "pending";
  const client = await createClient();
  const rows = await fetchCaseEvidence(client, org.organisation_id, status);
  const names = await fetchProfileNames(client, rows.flatMap((r) => [r.added_by, r.verified_by]).filter((x): x is string => Boolean(x)));
  const canVerify = can(org, "cases.verify");

  return (
    <>
      <PageHeader
        title="Evidence Management"
        description="Evidence added to cases. Each item is checked by someone other than the person who added it, and is never edited afterwards. Files themselves are kept in your document store; cases hold references."
      />
      <nav aria-label="Evidence status" className="flex flex-wrap gap-1">
        {STATUSES.map((s) => (
          <Link
            key={s}
            href={s === "pending" ? "/cases/evidence" : `/cases/evidence?status=${s}`}
            aria-current={s === status ? "page" : undefined}
            className={cn("rounded-md px-3 py-1.5 text-sm", s === status ? "bg-surface-200 text-foreground" : "text-foreground-light hover:bg-surface-100")}
          >
            {s === "pending" ? "Waiting for verification" : humanise(s)}
          </Link>
        ))}
      </nav>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No evidence here.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Case</TableHead>
                  <TableHead>Kind</TableHead>
                  <TableHead>What it shows</TableHead>
                  <TableHead>Added</TableHead>
                  <TableHead>Status</TableHead>
                  {canVerify && status === "pending" ? <TableHead>Review</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      <Link href={`/cases/${e.case_id}`} className="text-brand-link hover:underline">
                        {e.case_number ? `C-${e.case_number}` : "Case"}
                      </Link>{" "}
                      <SyntheticBadge synthetic={e.is_synthetic} />
                      <div className="text-xs text-foreground-lighter">{e.business_name}</div>
                    </TableCell>
                    <TableCell className="text-xs">{humanise(e.kind)}</TableCell>
                    <TableCell className="max-w-96 text-sm whitespace-normal">
                      {e.description}
                      {e.reference ? <div className="text-xs break-all text-foreground-lighter">{e.reference}</div> : null}
                    </TableCell>
                    <TableCell className="text-xs">
                      <DateTime value={e.created_at} />
                      <div className="text-foreground-lighter">{e.added_by ? (e.added_by === session.userId ? "you" : (names.get(e.added_by) ?? "a member")) : "system"}</div>
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(e.status)}>{humanise(e.status)}</StatusBadge>
                      {e.verification_note ? <div className="text-xs text-foreground-lighter">{e.verification_note}</div> : null}
                    </TableCell>
                    {canVerify && status === "pending" ? (
                      <TableCell>
                        {e.added_by === session.userId ? (
                          <span className="text-xs text-foreground-light">Someone else verifies your evidence</span>
                        ) : (
                          <EvidenceReviewActions evidenceId={e.id} />
                        )}
                      </TableCell>
                    ) : null}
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
