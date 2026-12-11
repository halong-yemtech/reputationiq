import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { humanise } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { CandidateActions } from "@/components/businesses/candidate-actions";
import { MatchSignals } from "@/components/businesses/match-signals";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchMatchCandidates, type BusinessSummary } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Possible duplicates" };

const STATUSES = ["pending", "merged", "distinct", "superseded"] as const;
type Status = (typeof STATUSES)[number];

function Summary({ business, role }: { business: BusinessSummary; role: string }) {
  return (
    <div className="space-y-0.5">
      <div className="text-xs text-foreground-lighter">{role}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/businesses/${business.id}`} className="font-medium text-brand-link hover:underline">
          {business.display_name}
        </Link>
        <SyntheticBadge synthetic={business.is_synthetic} />
      </div>
      <div className="text-xs text-foreground-light">
        {[business.street, business.suburb, business.state, business.postcode].filter(Boolean).join(", ") || "No address"}
      </div>
      <div className="text-xs text-foreground-light">
        {[business.phone_e164, business.website_domain, business.abn ? `ABN ${business.abn}` : null]
          .filter(Boolean)
          .join(" · ") || "No phone, website or ABN"}
      </div>
    </div>
  );
}

export default async function DuplicatesPage(props: PageProps<"/businesses/duplicates">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "businesses.read")) return <AccessDenied permission="businesses.read" />;
  const raw = (await props.searchParams).status;
  const status: Status = STATUSES.includes(raw as Status) ? (raw as Status) : "pending";
  const rows = await fetchMatchCandidates(await createClient(), org.organisation_id, status);
  const canManage = can(org, "businesses.manage") && status === "pending";

  return (
    <>
      <PageHeader
        title="Possible duplicates"
        description="Records that look alike but did not meet the automatic-link threshold. Deterministic matches (same provider listing, ABN, phone or website with the same name) are linked automatically and never appear here."
      />
      <nav className="flex flex-wrap gap-2 text-sm" aria-label="Filter by decision">
        {STATUSES.map((s) => (
          <Link
            key={s}
            href={s === "pending" ? "/businesses/duplicates" : `/businesses/duplicates?status=${s}`}
            aria-current={s === status ? "page" : undefined}
            className="rounded-md border px-2.5 py-1 text-foreground-light hover:bg-surface-200 aria-[current=page]:border-border-strong aria-[current=page]:bg-surface-200 aria-[current=page]:text-foreground"
          >
            {s === "pending" ? "Waiting for a decision" : humanise(s)}
          </Link>
        ))}
      </nav>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">
              {status === "pending" ? "Nothing to decide." : "No pairs with this decision."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Kept on merge</TableHead>
                  <TableHead>Newer record</TableHead>
                  <TableHead>Why they were paired</TableHead>
                  <TableHead>{status === "pending" ? "Suggested" : "Decided"}</TableHead>
                  {canManage ? <TableHead className="text-right">Decide</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="max-w-72 align-top whitespace-normal">
                      <Summary business={r.candidate} role="Existing" />
                    </TableCell>
                    <TableCell className="max-w-72 align-top whitespace-normal">
                      <Summary business={r.business} role="Discovered later" />
                    </TableCell>
                    <TableCell className="align-top">
                      <MatchSignals score={r.score} signals={r.signals} />
                      {r.decision_note ? <p className="mt-1 text-xs text-foreground-light">Note: {r.decision_note}</p> : null}
                    </TableCell>
                    <TableCell className="align-top">
                      <DateTime value={r.decided_at ?? r.created_at} />
                    </TableCell>
                    {canManage ? (
                      <TableCell className="align-top">
                        <CandidateActions
                          candidateId={r.id}
                          keepName={r.candidate.display_name}
                          mergeName={r.business.display_name}
                        />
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
