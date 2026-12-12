import {
  BadgeCheckIcon,
  ChevronRightIcon,
  FileSignatureIcon,
  MailIcon,
  ScaleIcon,
  ScrollTextIcon,
  ShieldAlertIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { TermsEditor, TermsStatusActions } from "@/components/commercial/terms-editor";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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

const n = (v: number) => v.toLocaleString("en-AU");
const authorityTone = (s: string) => (s === "verified" ? "ok" : s === "rejected" ? "critical" : "neutral");

export default async function AgreementsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "agreements.read")) return <AccessDenied permission="agreements.read" />;
  const supabase = await createClient();
  const [rows, terms] = await Promise.all([fetchAgreements(supabase, org.organisation_id), fetchTermsVersions(supabase, org.organisation_id)]);
  const canTerms = can(org, "terms.manage");
  const approved = terms.find((t) => t.status === "approved");

  const awaiting = rows.filter((a) => a.status === "sent").length;
  const toVerify = rows.filter((a) => a.status === "accepted" && a.authority_status === "pending").length;
  const active = rows.filter((a) => a.status === "active").length;
  const statuses = [...new Set(rows.map((a) => a.status))].sort();

  const tableRows: DataRow[] = rows.map((a) => ({
    id: a.id,
    search: `A-${a.agreement_number} ${a.agreement_number} ${a.business_name} ${a.accepted_name ?? ""} ${humanise(a.status)} ${humanise(a.authority_status)}`,
    facets: { status: a.status, authority: a.authority_status },
    sort: {
      agreement: a.agreement_number,
      business: a.business_name,
      status: a.status,
      authority: a.authority_status,
      accepted: a.accepted_at,
      signer: a.accepted_name,
      expires: a.token_expires_at,
      created: a.created_at,
    },
    export: { agreement: `A-${a.agreement_number}`, status: humanise(a.status), authority: humanise(a.authority_status) },
    cells: {
      agreement: (
        <span className="inline-flex items-center gap-2">
          <Link href={`/agreements/${a.id}`} className="font-medium text-brand-link tabular-nums hover:underline">
            A-{a.agreement_number}
          </Link>
          <SyntheticBadge synthetic={a.is_synthetic} />
        </span>
      ),
      business: <div className="max-w-64 whitespace-normal text-foreground">{a.business_name}</div>,
      status: <StatusBadge tone={toneForStatus(a.status)}>{humanise(a.status)}</StatusBadge>,
      authority: <StatusBadge tone={authorityTone(a.authority_status)}>{humanise(a.authority_status)}</StatusBadge>,
      accepted: a.accepted_at ? (
        <span className="text-xs">
          {a.accepted_name} · <DateTime value={a.accepted_at} />
        </span>
      ) : (
        "—"
      ),
      signer: a.accepted_name ?? "—",
      expires: a.token_expires_at ? <DateTime value={a.token_expires_at} /> : "—",
      created: <DateTime value={a.created_at} />,
    },
  }));

  return (
    <>
      <PageHeader
        title="Agreements"
        description="Agreements are accepted only through a secure, single-use link with a typed name and explicit confirmations. A positive reply is never an acceptance. Work starts after authority to act is verified."
        meta={
          approved ? (
            <StatusBadge tone="ok">Terms v{approved.version} approved</StatusBadge>
          ) : (
            <StatusBadge tone="warning">No approved terms</StatusBadge>
          )
        }
      />
      {!approved ? (
        <Alert>
          <TriangleAlertIcon className="text-warning" />
          <AlertTitle>No approved terms</AlertTitle>
          <AlertDescription>
            Agreements cannot be prepared until a terms version reviewed by a lawyer is approved below. The starter text contains placeholders and cannot be approved until they are replaced.
          </AlertDescription>
        </Alert>
      ) : null}
      <StatCardGrid>
        <StatCard
          label="Agreements"
          value={n(rows.length)}
          icon={FileSignatureIcon}
          tone="brand"
          hint={rows.length >= 200 ? "Showing the latest 200" : "Every status"}
        />
        <StatCard label="Awaiting acceptance" value={n(awaiting)} icon={MailIcon} tone="info" hint="Link sent, not yet accepted" />
        <StatCard
          label="Authority to verify"
          value={n(toVerify)}
          icon={ShieldAlertIcon}
          tone={toVerify > 0 ? "warning" : "default"}
          hint="Accepted; no work until verified"
        />
        <StatCard label="Active" value={n(active)} icon={BadgeCheckIcon} tone="brand" hint="Authority verified" />
      </StatCardGrid>
      <DataTable
        noun="agreements"
        searchPlaceholder="Agreement number, business or signer"
        columns={[
          { key: "agreement", header: "Agreement", sortable: true },
          { key: "business", header: "Business", sortable: true },
          { key: "status", header: "Status", sortable: true },
          { key: "authority", header: "Authority", sortable: true },
          { key: "accepted", header: "Accepted", sortable: true, hideBelow: "md", format: "date" },
          { key: "signer", header: "Signed by", hidden: true },
          { key: "expires", header: "Link expires", hidden: true, format: "date" },
          { key: "created", header: "Created", hidden: true, format: "date" },
        ]}
        facets={[
          ...(statuses.length > 1
            ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) }]
            : []),
          {
            key: "authority",
            label: "Authority",
            allLabel: "Any authority",
            options: ["pending", "verified", "rejected"].map((s) => ({ value: s, label: humanise(s) })),
          },
        ]}
        rows={tableRows}
        defaultSort={{ key: "agreement", dir: "desc" }}
        empty={
          <EmptyState
            icon={FileSignatureIcon}
            title="No agreements yet"
            description="Prepare one from a negotiation with a current quote."
            action={
              <Button variant="outline" asChild>
                <Link href="/negotiations">Go to negotiations</Link>
              </Button>
            }
          />
        }
      />

      <section className="space-y-3">
        <SectionHeading
          title="Terms versions"
          description="New agreements use the latest approved version; accepted agreements keep theirs."
        />
        {canTerms ? <TermsEditor termsId={null} title="Service terms" body={terms[0]?.body ?? STARTER_TERMS} /> : null}
        {terms.length === 0 ? (
          <Card>
            <EmptyState icon={ScaleIcon} title="No terms versions" description="Draft the service terms and have a lawyer review them before approval." />
          </Card>
        ) : null}
        {terms.map((t) => (
          <SectionCard
            key={t.id}
            title={`v${t.version} · ${t.title}`}
            icon={ScrollTextIcon}
            className={t.status === "approved" ? "border-brand/40" : undefined}
            description={
              <>
                {t.legal_review_reference ? `Legal review: ${t.legal_review_reference}` : "Not legally reviewed"}
                {t.approved_at ? (
                  <>
                    {" "}
                    · approved <DateTime value={t.approved_at} />
                  </>
                ) : null}
              </>
            }
            actions={<StatusBadge tone={toneForStatus(t.status)}>{humanise(t.status)}</StatusBadge>}
          >
            <div className="space-y-3">
              <details className="group rounded-lg border">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-sm text-brand-link [&::-webkit-details-marker]:hidden">
                  <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />
                  Show text
                </summary>
                <p className="border-t bg-surface-100 px-3 py-3 text-sm whitespace-pre-line text-foreground-light">{t.body}</p>
              </details>
              {canTerms ? (
                <div className="flex flex-wrap items-start gap-2">
                  {t.status === "draft" ? <TermsEditor termsId={t.id} title={t.title} body={t.body} /> : null}
                  <TermsStatusActions termsId={t.id} status={t.status} />
                </div>
              ) : null}
            </div>
          </SectionCard>
        ))}
      </section>
    </>
  );
}
