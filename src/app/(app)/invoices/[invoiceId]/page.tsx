import {
  BanknoteIcon,
  BellRingIcon,
  Building2Icon,
  CalendarClockIcon,
  CalendarIcon,
  FileDownIcon,
  FileSignatureIcon,
  FileTextIcon,
  HandCoinsIcon,
  HandshakeIcon,
  HashIcon,
  InfoIcon,
  LandmarkIcon,
  ListIcon,
  MailIcon,
  PauseIcon,
  ReceiptTextIcon,
  SendIcon,
  TriangleAlertIcon,
  Undo2Icon,
  VaultIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, DetailLayout, SectionCard, Timeline } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { formatIsoDate } from "@/components/finance/format";
import { InvoiceActions } from "@/components/finance/invoice-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchInvoice, OPEN_INVOICE_STATUSES, QueryError, type InvoiceDetail } from "@/lib/data/queries";
import { formatAbn } from "@/lib/identity/abn";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Invoice" };

async function load(id: string): Promise<InvoiceDetail | null> {
  try {
    return await fetchInvoice(await createClient(), id);
  } catch (error) {
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return null;
    throw error;
  }
}

const formatBsb = (bsb: string) => (/^\d{6}$/.test(bsb) ? `${bsb.slice(0, 3)}-${bsb.slice(3)}` : bsb);
const OPEN = new Set<string>(OPEN_INVOICE_STATUSES);

function timelineTone(status: string): "default" | "warning" | "critical" {
  const tone = toneForStatus(status);
  return tone === "critical" ? "critical" : tone === "warning" ? "warning" : "default";
}

export default async function InvoicePage(props: PageProps<"/invoices/[invoiceId]">) {
  const { invoiceId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "invoices.read")) return <AccessDenied permission="invoices.read" />;
  if (!isUuid(invoiceId)) notFound();
  const detail = await load(invoiceId);
  if (!detail) notFound();
  const { invoice } = detail;
  const lines = detail.lines.filter((l) => !l.released);
  const released = detail.lines.filter((l) => l.released);
  const reappeared = lines.filter((l) => l.reappeared_at);
  const outstanding = invoice.total_cents - invoice.paid_cents;
  const bank = invoice.bank_details;
  const owing = Math.max(outstanding, 0);

  // Emails without a reminder kind are the payment request itself.
  const emailKind = (m: (typeof detail.messages)[number]) => m.reminder_kind ?? "payment_request";
  const emailLabel = (kind: string) => (kind === "payment_request" ? "Payment request" : `Reminder: ${humanise(kind)}`);
  const emailKinds = [...new Set(detail.messages.map(emailKind))].sort();
  const emailStatuses = [...new Set(detail.messages.map((m) => m.status))].sort();
  const emailRows: DataRow[] = detail.messages.map((m) => ({
    id: m.id,
    search: `${emailLabel(emailKind(m))} ${m.to_address} ${humanise(m.status)}`,
    facets: { kind: emailKind(m), status: m.status },
    sort: { email: emailLabel(emailKind(m)), to: m.to_address, status: m.status, sent: m.sent_at ?? m.created_at },
    export: { status: humanise(m.status) },
    cells: {
      email: <span className="text-xs">{emailLabel(emailKind(m))}</span>,
      to: <span className="text-xs">{m.to_address}</span>,
      status: <StatusBadge tone={toneForStatus(m.status)}>{humanise(m.status)}</StatusBadge>,
      sent: (
        <span className="text-xs">
          <DateTime value={m.sent_at ?? m.created_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <BackLink href="/invoices">Invoices</BackLink>
      <PageHeader
        title={invoice.number_label ? `Invoice ${invoice.number_label}` : "Draft invoice"}
        description={invoice.title}
        meta={
          <>
            <StatusBadge tone={toneForStatus(invoice.status)}>{humanise(invoice.status)}</StatusBadge>
            {invoice.reminders_paused ? <StatusBadge tone="neutral">Reminders paused</StatusBadge> : null}
            {invoice.payment_arrangement ? <StatusBadge tone="info">Arrangement</StatusBadge> : null}
            <SyntheticBadge synthetic={invoice.is_synthetic} />
          </>
        }
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <a href={`/invoices/${invoice.id}/pdf`} target="_blank" rel="noopener">
                <FileDownIcon /> PDF
              </a>
            </Button>
            <InvoiceActions
              invoiceId={invoice.id}
              status={invoice.status}
              remindersPaused={invoice.reminders_paused}
              hasArrangement={Boolean(invoice.payment_arrangement)}
              permissions={{ manage: can(org, "invoices.manage"), cancel: can(org, "invoices.cancel"), writeOff: can(org, "invoices.write_off") }}
              className="max-w-md sm:justify-end"
            />
          </>
        }
      />
      {reappeared.length > 0 ? (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>A review on this invoice reappeared</AlertTitle>
          <AlertDescription>
            {reappeared.map((l) => `case ${l.case_number}`).join(", ")} reappeared after removal was verified. Automatic issuing skips this
            invoice: apply the agreement terms before issuing it by hand, or cancel it and reinvoice without that line.
          </AlertDescription>
        </Alert>
      ) : null}
      {invoice.status_reason ? (
        <p className="flex items-start gap-2 text-sm text-foreground-light">
          <InfoIcon className="mt-0.5 size-4 shrink-0 text-foreground-lighter" aria-hidden />
          <span>
            Last status note: <span className="text-foreground">{invoice.status_reason}</span>
          </span>
        </p>
      ) : null}

      <StatCardGrid>
        <StatCard
          label="Total incl. GST"
          value={formatAudCents(invoice.total_cents)}
          icon={ReceiptTextIcon}
          tone="brand"
          hint={`${formatAudCents(invoice.subtotal_cents)} + ${formatAudCents(invoice.gst_cents)} GST`}
        />
        <StatCard
          label="Paid"
          value={formatAudCents(invoice.paid_cents)}
          icon={LandmarkIcon}
          tone="info"
          hint={`${detail.payments.length.toLocaleString("en-AU")} allocation${detail.payments.length === 1 ? "" : "s"} from bank statements`}
        />
        <StatCard
          label="Outstanding"
          value={formatAudCents(owing)}
          icon={HandCoinsIcon}
          tone={invoice.status === "overdue" ? "critical" : owing > 0 && OPEN.has(invoice.status) ? "warning" : "default"}
          hint={invoice.status === "overdue" ? "Past the due date" : invoice.status === "draft" ? "Not issued yet" : humanise(invoice.status)}
        />
        <StatCard
          label="Due"
          value={invoice.due_date ? formatIsoDate(invoice.due_date) : `${invoice.payment_terms_days} days`}
          icon={CalendarClockIcon}
          hint={invoice.issue_date ? `Issued ${formatIsoDate(invoice.issue_date)}` : "After issue"}
        />
      </StatCardGrid>

      <DetailLayout
        main={
          <>
            <SectionCard title="Summary" icon={FileTextIcon}>
              <DetailGrid>
                <DetailItem label="Client" icon={Building2Icon}>
                  <Link href={`/businesses/${invoice.business_id}`} className="text-brand-link hover:underline">
                    {invoice.customer.business_name ?? detail.business.display_name}
                  </Link>
                  {invoice.customer.abn ? <div className="text-xs text-foreground-lighter">ABN {formatAbn(invoice.customer.abn)}</div> : null}
                </DetailItem>
                <DetailItem label="Agreement" icon={FileSignatureIcon}>
                  {invoice.agreement_id ? (
                    <Link href={`/agreements/${invoice.agreement_id}`} className="text-brand-link hover:underline">
                      A-{detail.agreement_number}
                    </Link>
                  ) : (
                    "—"
                  )}
                </DetailItem>
                <DetailItem label="Payment reference" icon={HashIcon}>
                  <span className="font-mono">{invoice.payment_reference ?? "Allocated on issue"}</span>
                </DetailItem>
                <DetailItem label="Issue date" icon={CalendarIcon}>
                  {formatIsoDate(invoice.issue_date)}
                </DetailItem>
                <DetailItem label="Due date" icon={CalendarClockIcon}>
                  {invoice.due_date ? formatIsoDate(invoice.due_date) : `${invoice.payment_terms_days} days after issue`}
                </DetailItem>
                <DetailItem label="Sent" icon={SendIcon}>
                  <DateTime value={invoice.sent_at} />
                </DetailItem>
                {invoice.payment_arrangement ? (
                  <DetailItem label="Payment arrangement" icon={HandshakeIcon} className="sm:col-span-2 lg:col-span-3">
                    {invoice.payment_arrangement}
                  </DetailItem>
                ) : null}
                {invoice.reminders_paused_reason ? (
                  <DetailItem label="Reminders paused because" icon={PauseIcon} className="sm:col-span-2 lg:col-span-3">
                    {invoice.reminders_paused_reason}
                  </DetailItem>
                ) : null}
              </DetailGrid>
            </SectionCard>

            <SectionCard title="Lines" icon={ListIcon} description="One line per verified removal. Prices come from the accepted agreement, never from AI.">
              {lines.length === 0 ? (
                <EmptyState icon={ListIcon} title="No lines" description="Verified removals on this agreement are added as lines." className="py-8" />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Case</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead className="text-right">Qty</TableHead>
                      <TableHead className="text-right">Unit price</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {lines.map((l) => (
                      <TableRow key={l.id}>
                        <TableCell>
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <Link href={`/cases/${l.case_id}`} className="font-medium text-brand-link tabular-nums hover:underline">
                              C-{l.case_number}
                            </Link>
                            {l.reappeared_at ? <StatusBadge tone="critical">Reappeared</StatusBadge> : null}
                          </span>
                        </TableCell>
                        <TableCell className="max-w-96 whitespace-normal">{l.description}</TableCell>
                        <TableCell className="text-right tabular-nums">{l.quantity}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatAudCents(l.unit_price_cents)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatAudCents(l.line_amount_cents)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <dl className="ml-auto w-full max-w-xs space-y-1.5 pt-4 text-sm tabular-nums">
                <div className="flex justify-between text-foreground-light">
                  <dt>Subtotal</dt>
                  <dd>{formatAudCents(invoice.subtotal_cents)}</dd>
                </div>
                <div className="flex justify-between text-foreground-light">
                  <dt>GST ({invoice.gst_rate_bps / 100}%)</dt>
                  <dd>{formatAudCents(invoice.gst_cents)}</dd>
                </div>
                <div className="flex justify-between border-t pt-1.5 font-medium text-foreground">
                  <dt>Total</dt>
                  <dd>{formatAudCents(invoice.total_cents)}</dd>
                </div>
                <div className="flex justify-between text-foreground-light">
                  <dt>Paid</dt>
                  <dd>{formatAudCents(invoice.paid_cents)}</dd>
                </div>
                <div className="flex justify-between font-semibold text-foreground">
                  <dt>Outstanding</dt>
                  <dd>{formatAudCents(owing)}</dd>
                </div>
              </dl>
              {released.length > 0 ? (
                <p className="pt-3 text-xs text-foreground-lighter">
                  {released.length} line{released.length === 1 ? " was" : "s were"} released when the invoice was cancelled, so the outcomes can be
                  invoiced again.
                </p>
              ) : null}
            </SectionCard>

            <section className="space-y-3">
              <SectionHeading title="Emails" description="Payment requests and reminders, sent in the client's conversation." />
              <DataTable
                noun="emails"
                searchPlaceholder="Email kind or address"
                columns={[
                  { key: "email", header: "Email" },
                  { key: "to", header: "To" },
                  { key: "status", header: "Status" },
                  { key: "sent", header: "Sent", format: "date" },
                ]}
                facets={[
                  ...(emailKinds.length > 1
                    ? [{ key: "kind", label: "Email", allLabel: "Any email", options: emailKinds.map((k) => ({ value: k, label: emailLabel(k) })) }]
                    : []),
                  ...(emailStatuses.length > 1
                    ? [{ key: "status", label: "Status", allLabel: "Any status", options: emailStatuses.map((v) => ({ value: v, label: humanise(v) })) }]
                    : []),
                ]}
                rows={emailRows}
                pageSize={10}
                empty={<EmptyState icon={MailIcon} title="No emails yet" description="The payment request is emailed when the invoice is issued." className="py-8" />}
              />
            </section>
          </>
        }
        side={
          <>
            <SectionCard title="Payments" icon={LandmarkIcon} description="Allocated from bank statement lines. Refunds show as negative amounts.">
              {detail.payments.length === 0 ? (
                <EmptyState icon={BanknoteIcon} title="No payments allocated" description="Payments are matched from imported bank statements." className="py-6" />
              ) : (
                <Timeline
                  items={detail.payments.map((p) => ({
                    id: p.id,
                    icon: p.amount_cents < 0 ? Undo2Icon : BanknoteIcon,
                    tone: p.amount_cents < 0 ? ("warning" as const) : ("brand" as const),
                    title: (
                      <span>
                        <span className="font-medium tabular-nums">{formatAudCents(p.amount_cents)}</span>{" "}
                        <span className="text-foreground-light">{p.amount_cents < 0 ? "refunded" : "received"}</span>
                      </span>
                    ),
                    meta: `${formatIsoDate(p.transaction_date)} · ${humanise(p.source)} · matched by ${humanise(p.method).toLowerCase()}`,
                    body: p.evidence_reference ? <span className="text-xs break-all">{p.evidence_reference}</span> : undefined,
                  }))}
                />
              )}
            </SectionCard>

            <SectionCard
              title="Bank details on this invoice"
              icon={VaultIcon}
              description="Frozen when the invoice was issued. Later changes to the company's bank details do not alter it."
            >
              {bank ? (
                <DetailGrid columns={2}>
                  <DetailItem label="Bank">{bank.bank_name}</DetailItem>
                  <DetailItem label="Account name">{bank.account_name}</DetailItem>
                  <DetailItem label="BSB">
                    <span className="font-mono">{formatBsb(bank.bsb)}</span>
                  </DetailItem>
                  <DetailItem label="Account number">
                    <span className="font-mono">{bank.account_number}</span>
                  </DetailItem>
                  <DetailItem label="Supplier">{bank.business_name}</DetailItem>
                  <DetailItem label="Supplier ABN">{formatAbn(bank.abn)}</DetailItem>
                </DetailGrid>
              ) : (
                <p className="text-sm text-foreground-light">Added from the active bank details when the invoice is issued.</p>
              )}
            </SectionCard>

            <SectionCard
              title="Reminders"
              icon={BellRingIcon}
              description="Sent on the schedule in billing settings; none while disputed, paused or under an arrangement."
            >
              {detail.reminders.length === 0 ? (
                <p className="text-sm text-foreground-lighter">No reminders yet.</p>
              ) : (
                <Timeline
                  items={detail.reminders.map((r) => ({
                    id: r.kind,
                    icon: BellRingIcon,
                    tone: timelineTone(r.status),
                    title: (
                      <span className="flex flex-wrap items-center gap-2">
                        {humanise(r.kind)}
                        <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
                      </span>
                    ),
                    meta: <DateTime value={r.created_at} />,
                    body: r.detail ? <span className="text-xs">{r.detail}</span> : undefined,
                  }))}
                />
              )}
            </SectionCard>
          </>
        }
      />
    </>
  );
}
