import { FileDownIcon, TriangleAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { InvoiceActions } from "@/components/finance/invoice-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchInvoice, QueryError, type InvoiceDetail } from "@/lib/data/queries";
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

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-foreground-lighter">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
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

  return (
    <>
      <PageHeader
        title={invoice.number_label ? `Invoice ${invoice.number_label}` : "Draft invoice"}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={toneForStatus(invoice.status)}>{humanise(invoice.status)}</StatusBadge>
            {invoice.reminders_paused ? <StatusBadge tone="neutral">Reminders paused</StatusBadge> : null}
            <SyntheticBadge synthetic={invoice.is_synthetic} />
            <span>{invoice.title}</span>
          </span>
        }
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={`/invoices/${invoice.id}/pdf`} target="_blank" rel="noopener">
              <FileDownIcon /> PDF
            </a>
          </Button>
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
        <p className="text-sm text-foreground-light">
          Last status note: <span className="text-foreground">{invoice.status_reason}</span>
        </p>
      ) : null}
      <InvoiceActions
        invoiceId={invoice.id}
        status={invoice.status}
        remindersPaused={invoice.reminders_paused}
        hasArrangement={Boolean(invoice.payment_arrangement)}
        permissions={{ manage: can(org, "invoices.manage"), cancel: can(org, "invoices.cancel"), writeOff: can(org, "invoices.write_off") }}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Summary</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-4 sm:grid-cols-3">
              <Fact label="Client">
                <Link href={`/businesses/${invoice.business_id}`} className="text-brand-link hover:underline">
                  {invoice.customer.business_name ?? detail.business.display_name}
                </Link>
                {invoice.customer.abn ? <div className="text-xs text-foreground-lighter">ABN {formatAbn(invoice.customer.abn)}</div> : null}
              </Fact>
              <Fact label="Agreement">
                {invoice.agreement_id ? (
                  <Link href={`/agreements/${invoice.agreement_id}`} className="text-brand-link hover:underline">
                    A-{detail.agreement_number}
                  </Link>
                ) : (
                  "—"
                )}
              </Fact>
              <Fact label="Payment reference">
                <span className="font-mono">{invoice.payment_reference ?? "Allocated on issue"}</span>
              </Fact>
              <Fact label="Issue date">{invoice.issue_date ?? "—"}</Fact>
              <Fact label="Due date">{invoice.due_date ?? `${invoice.payment_terms_days} days after issue`}</Fact>
              <Fact label="Sent">
                <DateTime value={invoice.sent_at} />
              </Fact>
              {invoice.payment_arrangement ? (
                <div className="sm:col-span-3">
                  <Fact label="Payment arrangement">{invoice.payment_arrangement}</Fact>
                </div>
              ) : null}
              {invoice.reminders_paused_reason ? (
                <div className="sm:col-span-3">
                  <Fact label="Reminders paused because">{invoice.reminders_paused_reason}</Fact>
                </div>
              ) : null}
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Amounts</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="space-y-2 text-sm tabular-nums">
              <div className="flex justify-between">
                <dt>Subtotal</dt>
                <dd>{formatAudCents(invoice.subtotal_cents)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>GST ({invoice.gst_rate_bps / 100}%)</dt>
                <dd>{formatAudCents(invoice.gst_cents)}</dd>
              </div>
              <div className="flex justify-between font-medium">
                <dt>Total</dt>
                <dd>{formatAudCents(invoice.total_cents)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Paid</dt>
                <dd>{formatAudCents(invoice.paid_cents)}</dd>
              </div>
              <div className="flex justify-between font-medium">
                <dt>Outstanding</dt>
                <dd>{formatAudCents(Math.max(outstanding, 0))}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Lines</CardTitle>
          <CardDescription>One line per verified removal. Prices come from the accepted agreement, never from AI.</CardDescription>
        </CardHeader>
        <CardContent>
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
                    <Link href={`/cases/${l.case_id}`} className="text-brand-link hover:underline">
                      C-{l.case_number}
                    </Link>
                    {l.reappeared_at ? (
                      <>
                        {" "}
                        <StatusBadge tone="critical">Reappeared</StatusBadge>
                      </>
                    ) : null}
                  </TableCell>
                  <TableCell className="max-w-96 whitespace-normal">{l.description}</TableCell>
                  <TableCell className="text-right tabular-nums">{l.quantity}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatAudCents(l.unit_price_cents)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatAudCents(l.line_amount_cents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {released.length > 0 ? (
            <p className="p-4 text-xs text-foreground-lighter">
              {released.length} line{released.length === 1 ? " was" : "s were"} released when the invoice was cancelled, so the outcomes can be
              invoiced again.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Bank details on this invoice</CardTitle>
            <CardDescription>Frozen when the invoice was issued. Later changes to the organisation&apos;s bank details do not alter it.</CardDescription>
          </CardHeader>
          <CardContent>
            {bank ? (
              <dl className="grid gap-3 sm:grid-cols-2">
                <Fact label="Bank">{bank.bank_name}</Fact>
                <Fact label="Account name">{bank.account_name}</Fact>
                <Fact label="BSB">{formatBsb(bank.bsb)}</Fact>
                <Fact label="Account number">{bank.account_number}</Fact>
                <Fact label="Supplier">{bank.business_name}</Fact>
                <Fact label="Supplier ABN">{formatAbn(bank.abn)}</Fact>
              </dl>
            ) : (
              <p className="p-4 text-sm text-foreground-light">Added from the active bank details when the invoice is issued.</p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Payments</CardTitle>
            <CardDescription>Allocated from bank statement lines. Refunds show as negative amounts.</CardDescription>
          </CardHeader>
          <CardContent>
            {detail.payments.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">No payments allocated.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Matched by</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.payments.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="text-xs tabular-nums">{p.transaction_date}</TableCell>
                      <TableCell className="text-xs">
                        {humanise(p.source)}
                        {p.evidence_reference ? <div className="text-foreground-lighter">{p.evidence_reference}</div> : null}
                      </TableCell>
                      <TableCell className="text-xs">{humanise(p.method)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudCents(p.amount_cents)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Reminders</CardTitle>
            <CardDescription>Sent on the schedule in billing settings; none while disputed, paused or under an arrangement.</CardDescription>
          </CardHeader>
          <CardContent>
            {detail.reminders.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">No reminders yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Kind</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>When</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.reminders.map((r) => (
                    <TableRow key={r.kind}>
                      <TableCell className="text-xs">{humanise(r.kind)}</TableCell>
                      <TableCell>
                        <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
                        {r.detail ? <div className="text-xs text-foreground-lighter">{r.detail}</div> : null}
                      </TableCell>
                      <TableCell className="text-xs">
                        <DateTime value={r.created_at} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Emails</CardTitle>
            <CardDescription>Payment requests and reminders, sent in the client&apos;s conversation.</CardDescription>
          </CardHeader>
          <CardContent>
            {detail.messages.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">No emails yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Email</TableHead>
                    <TableHead>To</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Sent</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.messages.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="text-xs">{m.reminder_kind ? `Reminder: ${humanise(m.reminder_kind)}` : "Payment request"}</TableCell>
                      <TableCell className="text-xs">{m.to_address}</TableCell>
                      <TableCell>
                        <StatusBadge tone={toneForStatus(m.status)}>{humanise(m.status)}</StatusBadge>
                      </TableCell>
                      <TableCell className="text-xs">
                        <DateTime value={m.sent_at ?? m.created_at} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
