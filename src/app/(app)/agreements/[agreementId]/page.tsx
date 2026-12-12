import {
  BadgeCheckIcon,
  BadgeDollarSignIcon,
  Building2Icon,
  CalculatorIcon,
  ClockIcon,
  FilePlusIcon,
  FileSignatureIcon,
  HandshakeIcon,
  HistoryIcon,
  InfoIcon,
  ReceiptTextIcon,
  ScrollTextIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldXIcon,
  StarIcon,
  UserRoundIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, DetailLayout, SectionCard, Timeline } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { AuthorityActions, TerminateAgreementButton } from "@/components/commercial/agreement-actions";
import { SendAgreementButton } from "@/components/commercial/negotiation-actions";
import { CreateInvoiceButton } from "@/components/finance/invoice-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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

const authorityTone = (s: string) => (s === "verified" ? "ok" : s === "rejected" ? "critical" : "neutral");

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
  const canInvoices = can(org, "invoices.read");
  const [names, invoices] = await Promise.all([
    fetchProfileNames(client, [a.authority_verified_by, a.created_by].filter((x): x is string => Boolean(x))),
    canInvoices ? fetchAgreementInvoices(client, a.id) : Promise.resolve([]),
  ]);
  const canManage = can(org, "agreements.manage");
  const open = ["draft", "sent", "accepted", "active"].includes(a.status);
  const invoicedCents = invoices.reduce((s, i) => s + i.total_cents, 0);

  const record = [
    {
      id: "prepared",
      icon: FilePlusIcon,
      title: "Prepared",
      meta: (
        <>
          <DateTime value={a.created_at} />
          {a.created_by ? ` by ${names.get(a.created_by) ?? "a member"}` : ""}
        </>
      ),
    },
    ...(a.token_expires_at && a.status === "sent"
      ? [{ id: "expires", icon: ClockIcon, tone: "warning" as const, title: "Link expires", meta: <DateTime value={a.token_expires_at} /> }]
      : []),
    ...(a.accepted_at
      ? [
          {
            id: "accepted",
            icon: BadgeCheckIcon,
            tone: "brand" as const,
            title: (
              <>
                Accepted by <span className="font-medium">{a.accepted_name}</span>
              </>
            ),
            meta: <DateTime value={a.accepted_at} />,
            body: (
              <div className="space-y-0.5 text-xs text-foreground-lighter">
                <div className="break-all">
                  IP {a.accepted_ip ?? "—"} · {a.accepted_user_agent?.slice(0, 80) ?? ""}
                </div>
                <div>Snapshot hash {a.accepted_snapshot_sha256?.slice(0, 12)}…</div>
              </div>
            ),
          },
        ]
      : []),
    ...(a.authority_verified_at
      ? [
          {
            id: "authority",
            icon: a.authority_status === "rejected" ? ShieldXIcon : ShieldCheckIcon,
            tone: a.authority_status === "rejected" ? ("critical" as const) : ("brand" as const),
            title: `Authority ${humanise(a.authority_status).toLowerCase()}`,
            meta: (
              <>
                <DateTime value={a.authority_verified_at} />
                {a.authority_verified_by ? ` by ${names.get(a.authority_verified_by) ?? "a member"}` : " automatically"}
              </>
            ),
            body: a.authority_note ? <span className="text-xs">{a.authority_note}</span> : undefined,
          },
        ]
      : []),
  ];

  return (
    <>
      <div className="space-y-3">
        <BackLink href="/agreements">Agreements</BackLink>
        <PageHeader
          title={`Agreement A-${a.agreement_number}`}
          description={d.business.display_name}
          meta={
            <>
              <StatusBadge tone={toneForStatus(a.status)}>{humanise(a.status)}</StatusBadge>
              <StatusBadge tone={authorityTone(a.authority_status)}>Authority {humanise(a.authority_status)}</StatusBadge>
              <SyntheticBadge synthetic={a.is_synthetic} />
            </>
          }
          actions={
            <>
              <Button variant="outline" asChild>
                <Link href={`/negotiations/${a.negotiation_id}`}>
                  <HandshakeIcon /> Negotiation
                </Link>
              </Button>
              {canManage && a.status === "draft" ? <SendAgreementButton agreementId={a.id} /> : null}
              {can(org, "agreements.verify") && a.status === "accepted" && a.authority_status === "pending" ? (
                <AuthorityActions agreementId={a.id} />
              ) : null}
              {canManage && open ? <TerminateAgreementButton agreementId={a.id} /> : null}
            </>
          }
        />
      </div>
      {a.status === "accepted" && a.authority_status === "pending" ? (
        <Alert>
          <ShieldAlertIcon className="text-warning" />
          <AlertTitle>Verify authority before any work</AlertTitle>
          <AlertDescription>
            The representative&apos;s email does not match the business website. Confirm by phone using independently found details, then record the check.
          </AlertDescription>
        </Alert>
      ) : null}
      {a.status_reason ? (
        <Alert>
          <InfoIcon />
          <AlertDescription>{a.status_reason}</AlertDescription>
        </Alert>
      ) : null}

      {content ? (
        <StatCardGrid>
          <StatCard
            label="Price per removed review"
            value={formatAud(content.unit_price_cents)}
            icon={BadgeDollarSignIcon}
            tone="brand"
            hint={`Plus GST (${bpsToPercent(content.gst_rate_bps)}%)`}
          />
          <StatCard label="Reviews covered" value={d.items.length} icon={StarIcon} tone="rating" hint="Each billed only if its removal is verified" />
          <StatCard
            label="Estimated total"
            value={formatAud(content.estimated_total_cents)}
            icon={CalculatorIcon}
            tone="info"
            hint="Incl. GST, if every review is removed"
          />
          {canInvoices ? (
            <StatCard
              label="Invoiced"
              value={formatAudCents(invoicedCents)}
              icon={ReceiptTextIcon}
              hint={`${invoices.length} invoice${invoices.length === 1 ? "" : "s"}`}
            />
          ) : (
            <StatCard label="Terms" value={`v${content.terms.version}`} icon={ScrollTextIcon} hint={content.terms.title} />
          )}
        </StatCardGrid>
      ) : null}

      <DetailLayout
        main={
          <SectionCard
            title="What the customer agrees to"
            icon={FileSignatureIcon}
            description={`Fixed when the link is sent. Content hash ${a.content_sha256.slice(0, 12)}…`}
          >
            {content ? (
              <div className="space-y-5 text-sm">
                <DetailGrid columns={2}>
                  <DetailItem label="Customer" icon={Building2Icon}>
                    {content.customer.legal_name ?? content.customer.business_name}
                    {content.customer.abn ? ` · ABN ${content.customer.abn}` : ""}
                    <span className="block text-foreground-light">{content.customer.address}</span>
                  </DetailItem>
                  <DetailItem label="Representative" icon={UserRoundIcon}>
                    {[content.representative.name, content.representative.role].filter(Boolean).join(", ") || "—"}
                    <span className="block text-foreground-light">{content.representative.email}</span>
                  </DetailItem>
                  <DetailItem label="Scope" className="sm:col-span-2">
                    {content.scope}
                  </DetailItem>
                  <DetailItem label="Price" icon={BadgeDollarSignIcon} className="sm:col-span-2">
                    <span className="tabular-nums">
                      {formatAud(content.unit_price_cents)} per removed review, plus GST ({bpsToPercent(content.gst_rate_bps)}%). Estimated for{" "}
                      {content.quantity} review(s): {formatAud(content.estimated_subtotal_cents)} + {formatAud(content.estimated_gst_cents)} GST ={" "}
                      {formatAud(content.estimated_total_cents)}.
                    </span>
                  </DetailItem>
                </DetailGrid>
                <ul className="space-y-2 rounded-lg border bg-surface-100 p-4 text-foreground">
                  <li>{content.billing_conditions}</li>
                  <li>{content.success_criteria}</li>
                  <li>{content.payment_deadline}</li>
                </ul>
                <p className="flex items-center gap-1.5 text-foreground-light">
                  <ScrollTextIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                  Terms v{content.terms.version} · {content.terms.title}
                  {d.terms?.legal_review_reference ? ` (legal review: ${d.terms.legal_review_reference})` : ""}
                </p>
              </div>
            ) : (
              <p className="text-sm text-foreground-light">The stored content could not be read.</p>
            )}
          </SectionCard>
        }
        side={
          <>
            <SectionCard title="Reviews covered" icon={StarIcon}>
              {d.items.length === 0 ? (
                <p className="text-sm text-foreground-lighter">None.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {d.items.map((i) => (
                    <li key={i.id} className="flex justify-between gap-3">
                      <span className="min-w-0 text-foreground-light">{i.description}</span>
                      <span className="shrink-0 font-medium text-foreground tabular-nums">{formatAud(i.unit_price_cents)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>
            {canInvoices ? (
              <SectionCard title="Invoices" icon={ReceiptTextIcon} description="Drafted automatically when a removal is verified.">
                <div className="space-y-3 text-sm">
                  {invoices.length === 0 ? <p className="text-foreground-lighter">None yet.</p> : null}
                  {invoices.length > 0 ? (
                    <ul className="space-y-2">
                      {invoices.map((i) => (
                        <li key={i.id} className="flex items-center justify-between gap-2">
                          <Link href={`/invoices/${i.id}`} className="font-medium text-brand-link hover:underline">
                            {i.number_label ?? "Draft"}
                          </Link>
                          <span className="flex items-center gap-2">
                            <span className="tabular-nums">{formatAudCents(i.total_cents)}</span>
                            <StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {can(org, "invoices.manage") && ["active", "completed"].includes(a.status) ? <CreateInvoiceButton agreementId={a.id} /> : null}
                </div>
              </SectionCard>
            ) : null}
            <SectionCard title="Record" icon={HistoryIcon}>
              <Timeline items={record} />
            </SectionCard>
          </>
        }
      />
    </>
  );
}
