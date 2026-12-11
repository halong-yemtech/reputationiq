import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { TermsEditor, TermsStatusActions } from "@/components/commercial/terms-editor";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchAgreements, fetchTermsVersions } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Agreements" };

const STARTER_TERMS = `1. Services. We assess the listed Google reviews against Google's published policies and report those that appear to breach them through Google's official channels. We do not write, buy or fabricate reviews, and we do not report reviews in bulk.

2. No guarantee. Google decides whether a review is removed. No removal is guaranteed.

3. Fees. You pay the agreed unit price, plus GST, only for each listed review whose removal we verify (absent at two checks at least 7 days apart, confirmed by a person). [PLACEHOLDER: invoicing and payment terms]

4. Authority. You confirm you are authorised to act for the business. [PLACEHOLDER: verification process]

5. Privacy. [PLACEHOLDER: privacy terms]

6. Termination, liability and governing law. [PLACEHOLDER: to be drafted by a lawyer]`;

export default async function AgreementsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "agreements.read")) return <AccessDenied permission="agreements.read" />;
  const supabase = await createClient();
  const [rows, terms] = await Promise.all([fetchAgreements(supabase, org.organisation_id), fetchTermsVersions(supabase, org.organisation_id)]);
  const canTerms = can(org, "terms.manage");
  const approved = terms.find((t) => t.status === "approved");

  return (
    <>
      <PageHeader
        title="Agreements"
        description="Agreements are accepted only through a secure, single-use link with a typed name and explicit confirmations. A positive reply is never an acceptance. Work starts after authority to act is verified."
      />
      {!approved ? (
        <Alert>
          <AlertTitle>No approved terms</AlertTitle>
          <AlertDescription>
            Agreements cannot be prepared until a terms version reviewed by a lawyer is approved below. The starter text contains placeholders and cannot be approved until they are replaced.
          </AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No agreements yet. Prepare one from a negotiation with a current quote.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agreement</TableHead>
                  <TableHead>Business</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Authority</TableHead>
                  <TableHead>Accepted</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell>
                      <Link href={`/agreements/${a.id}`} className="text-brand-link hover:underline">
                        A-{a.agreement_number}
                      </Link>{" "}
                      <SyntheticBadge synthetic={a.is_synthetic} />
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">{a.business_name}</TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(a.status)}>{humanise(a.status)}</StatusBadge>
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={a.authority_status === "verified" ? "ok" : a.authority_status === "rejected" ? "critical" : "neutral"}>
                        {humanise(a.authority_status)}
                      </StatusBadge>
                    </TableCell>
                    <TableCell className="text-xs">
                      {a.accepted_at ? (
                        <>
                          {a.accepted_name} · <DateTime value={a.accepted_at} />
                        </>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg">Terms versions</h2>
          {canTerms ? <TermsEditor termsId={null} title="Service terms" body={terms[0]?.body ?? STARTER_TERMS} /> : null}
        </div>
        {terms.map((t) => (
          <Card key={t.id}>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>
                  v{t.version} · {t.title}
                </CardTitle>
                <StatusBadge tone={toneForStatus(t.status)}>{humanise(t.status)}</StatusBadge>
              </div>
              <CardDescription>
                {t.legal_review_reference ? `Legal review: ${t.legal_review_reference}` : "Not legally reviewed"}
                {t.approved_at ? (
                  <>
                    {" "}
                    · approved <DateTime value={t.approved_at} />
                  </>
                ) : null}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <details>
                <summary className="cursor-pointer text-sm text-brand-link">Show text</summary>
                <p className="mt-2 whitespace-pre-line text-sm">{t.body}</p>
              </details>
              {canTerms ? (
                <div className="flex flex-wrap items-start gap-2">
                  {t.status === "draft" ? <TermsEditor termsId={t.id} title={t.title} body={t.body} /> : null}
                  <TermsStatusActions termsId={t.id} status={t.status} />
                </div>
              ) : null}
            </CardContent>
          </Card>
        ))}
      </section>
    </>
  );
}
