import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { AuthorityActions, TerminateAgreementButton } from "@/components/commercial/agreement-actions";
import { SendAgreementButton } from "@/components/commercial/negotiation-actions";
import { CreateInvoiceButton } from "@/components/finance/invoice-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatAud } from "@/lib/commercial/pricing";
import { agreementContentSchema, fetchAgreement, fetchAgreementInvoices, fetchProfileNames, QueryError, type AgreementDetail } from "@/lib/data/queries";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { bpsToPercent, isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Agreement" };

async function load(id: string): Promise<AgreementDetail | null> {
  try {
    return await fetchAgreement(await createClient(), id);
  } catch (error) {
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return null;
    throw error;
  }
}

export default async function AgreementPage(props: PageProps<"/agreements/[agreementId]">) {
  const { agreementId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "agreements.read")) return <AccessDenied permission="agreements.read" />;
  if (!isUuid(agreementId)) notFound();
  const d = await load(agreementId);
  if (!d) notFound();
  const a = d.agreement;
  const content = agreementContentSchema.safeParse(a.content).data;
  const client = await createClient();
  const names = await fetchProfileNames(client, [a.authority_verified_by, a.created_by].filter((x): x is string => Boolean(x)));
  const canInvoices = can(org, "invoices.read");
  const invoices = canInvoices ? await fetchAgreementInvoices(client, a.id) : [];
  const canManage = can(org, "agreements.manage");
  const open = ["draft", "sent", "accepted", "active"].includes(a.status);

  return (
    <>
      <PageHeader
        title={`Agreement A-${a.agreement_number}`}
        description={d.business.display_name}
        actions={
          <>
            {canManage && a.status === "draft" ? <SendAgreementButton agreementId={a.id} /> : null}
            {can(org, "agreements.verify") && a.status === "accepted" && a.authority_status === "pending" ? <AuthorityActions agreementId={a.id} /> : null}
            {canManage && open ? <TerminateAgreementButton agreementId={a.id} /> : null}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={toneForStatus(a.status)}>{humanise(a.status)}</StatusBadge>
        <StatusBadge tone={a.authority_status === "verified" ? "ok" : a.authority_status === "rejected" ? "critical" : "neutral"}>
          Authority {humanise(a.authority_status)}
        </StatusBadge>
        <SyntheticBadge synthetic={a.is_synthetic} />
        <Link href={`/negotiations/${a.negotiation_id}`} className="text-brand-link hover:underline">
          Negotiation
        </Link>
      </div>
      {a.status === "accepted" && a.authority_status === "pending" ? (
        <Alert>
          <AlertTitle>Verify authority before any work</AlertTitle>
          <AlertDescription>
            The representative&apos;s email does not match the business website. Confirm by phone using independently found details, then record the check.
          </AlertDescription>
        </Alert>
      ) : null}
      {a.status_reason ? <p className="text-sm text-foreground-light">{a.status_reason}</p> : null}

      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <Card>
          <CardHeader>
            <CardTitle>What the customer agrees to</CardTitle>
            <CardDescription>Fixed when the link is sent. Content hash {a.content_sha256.slice(0, 12)}…</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {content ? (
              <>
                <div>
                  <div className="text-foreground-lighter">Customer</div>
                  <div>
                    {content.customer.legal_name ?? content.customer.business_name}
                    {content.customer.abn ? ` · ABN ${content.customer.abn}` : ""}
                  </div>
                  <div className="text-foreground-light">{content.customer.address}</div>
                </div>
                <div>
                  <div className="text-foreground-lighter">Representative</div>
                  <div>
                    {[content.representative.name, content.representative.role].filter(Boolean).join(", ") || "—"} · {content.representative.email}
                  </div>
                </div>
                <div>
                  <div className="text-foreground-lighter">Scope</div>
                  <p>{content.scope}</p>
                </div>
                <div>
                  <div className="text-foreground-lighter">Price</div>
                  <p className="tabular-nums">
                    {formatAud(content.unit_price_cents)} per removed review, plus GST ({bpsToPercent(content.gst_rate_bps)}%). Estimated for{" "}
                    {content.quantity} review(s): {formatAud(content.estimated_subtotal_cents)} + {formatAud(content.estimated_gst_cents)} GST ={" "}
                    {formatAud(content.estimated_total_cents)}.
                  </p>
                </div>
                <p>{content.billing_conditions}</p>
                <p>{content.success_criteria}</p>
                <p>{content.payment_deadline}</p>
                <p className="text-foreground-light">
                  Terms v{content.terms.version} · {content.terms.title}
                  {d.terms?.legal_review_reference ? ` (legal review: ${d.terms.legal_review_reference})` : ""}
                </p>
              </>
            ) : (
              <p className="text-foreground-light">The stored content could not be read.</p>
            )}
          </CardContent>
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Reviews covered</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              {d.items.map((i) => (
                <div key={i.id} className="flex justify-between gap-2">
                  <span>{i.description}</span>
                  <span className="tabular-nums">{formatAud(i.unit_price_cents)}</span>
                </div>
              ))}
            </CardContent>
          </Card>
          {canInvoices ? (
            <Card>
              <CardHeader>
                <CardTitle>Invoices</CardTitle>
                <CardDescription>Drafted automatically when a removal is verified.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {invoices.length === 0 ? <p className="text-foreground-light">None yet.</p> : null}
                {invoices.map((i) => (
                  <div key={i.id} className="flex items-center justify-between gap-2">
                    <Link href={`/invoices/${i.id}`} className="text-brand-link hover:underline">
                      {i.number_label ?? "Draft"}
                    </Link>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums">{formatAudCents(i.total_cents)}</span>
                      <StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>
                    </span>
                  </div>
                ))}
                {can(org, "invoices.manage") && ["active", "completed"].includes(a.status) ? <CreateInvoiceButton agreementId={a.id} /> : null}
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader>
              <CardTitle>Record</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-xs">
              <div>
                Prepared <DateTime value={a.created_at} />
                {a.created_by ? ` by ${names.get(a.created_by) ?? "a member"}` : ""}
              </div>
              {a.token_expires_at && a.status === "sent" ? (
                <div>
                  Link expires <DateTime value={a.token_expires_at} />
                </div>
              ) : null}
              {a.accepted_at ? (
                <>
                  <div>
                    Accepted by {a.accepted_name} on <DateTime value={a.accepted_at} />
                  </div>
                  <div className="text-foreground-lighter">
                    IP {a.accepted_ip ?? "—"} · {a.accepted_user_agent?.slice(0, 80) ?? ""}
                  </div>
                  <div className="text-foreground-lighter">Snapshot hash {a.accepted_snapshot_sha256?.slice(0, 12)}…</div>
                </>
              ) : null}
              {a.authority_verified_at ? (
                <div>
                  Authority {humanise(a.authority_status)} <DateTime value={a.authority_verified_at} />
                  {a.authority_verified_by ? ` by ${names.get(a.authority_verified_by) ?? "a member"}` : " automatically"}
                  {a.authority_note ? `: ${a.authority_note}` : ""}
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
