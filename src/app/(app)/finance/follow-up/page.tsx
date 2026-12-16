import { ClockAlertIcon, HandCoinsIcon, PhoneCallIcon, PhoneIcon, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid, type StatTone } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { formatIsoDate } from "@/components/finance/format";
import { LogCallDialog } from "@/components/orders/order-workflow";
import {
  dateInZone,
  fetchLeadCalls,
  fetchUnpaidInvoices,
  lastReminder,
  REMINDER_LABELS,
  type LeadCallRow,
} from "@/lib/data/orders";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { LEAD_CALL_OUTCOME_LABELS } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Follow-up calls" };

/** Request time helpers: a server component renders once per request. */
const isoDaysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const TIME_ZONE = "Australia/Sydney";
const n = (v: number) => v.toLocaleString("en-AU");

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
}

/**
 * Invoices to chase by phone: issued, unpaid and due today or earlier, with
 * the person who ordered (or the business's number) and how far the email
 * reminders have gone. Calls are logged against the customer file.
 */
export default async function FollowUpCallsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "invoices.read")) return <AccessDenied permission="invoices.read" />;

  const client = await createClient();
  const today = dateInZone(new Date(), TIME_ZONE);
  const since = isoDaysAgo(180);
  const [invoices, calls] = await Promise.all([
    fetchUnpaidInvoices(client, org.organisation_id),
    can(org, "businesses.read") ? fetchLeadCalls(client, org.organisation_id, { since, limit: 2000 }) : Promise.resolve([] as LeadCallRow[]),
  ]);
  const lastCall = new Map<string, LeadCallRow>();
  for (const c of calls) if (!lastCall.has(c.business_id)) lastCall.set(c.business_id, c);

  const due = invoices.filter((i) => i.status === "overdue" || (i.due_date !== null && i.due_date <= today));
  const owing = (i: (typeof due)[number]) => Math.max(i.total_cents - i.paid_cents, 0);
  const totalOwing = due.reduce((s, i) => s + owing(i), 0);
  const finalSent = due.filter((i) => lastReminder(i.reminders) === "overdue_2").length;
  const notCalled = due.filter((i) => {
    const c = lastCall.get(i.business_id);
    return !c || (i.due_date !== null && c.called_at.slice(0, 10) < i.due_date);
  }).length;

  const stats: { label: string; value: string; icon: LucideIcon; tone: StatTone; hint: string }[] = [
    { label: "To follow up", value: n(due.length), icon: PhoneIcon, tone: "brand", hint: "Unpaid and due today or earlier" },
    { label: "Outstanding", value: formatAudCents(totalOwing), icon: HandCoinsIcon, tone: totalOwing > 0 ? "warning" : "default", hint: "On these invoices" },
    { label: "Not called since due", value: n(notCalled), icon: PhoneCallIcon, tone: notCalled > 0 ? "critical" : "default", hint: "No call logged after the due date" },
    { label: "Final notice sent", value: n(finalSent), icon: ClockAlertIcon, tone: "info", hint: "Candidates for the collection export" },
  ];

  const rows: DataRow[] = due.map((i) => {
    const amount = owing(i);
    const overdueDays = i.due_date ? Math.max(daysBetween(i.due_date, today), 0) : 0;
    const reminder = lastReminder(i.reminders);
    const call = lastCall.get(i.business_id) ?? null;
    const contact = i.order?.contact_name ?? null;
    const phone = i.order?.contact_phone ?? i.business_phone;
    return {
      id: i.id,
      search: `${i.number_label ?? ""} ${i.business_name} ${contact ?? ""} ${i.order?.contact_email ?? ""} ${phone ?? ""} ${i.payment_reference ?? ""} ${i.order?.order_label ?? ""}`,
      facets: { reminder: reminder ?? "none", status: i.status },
      sort: {
        invoice: i.number_label,
        customer: i.business_name,
        due: i.due_date,
        overdue: overdueDays,
        outstanding: amount,
        call: call?.called_at ?? null,
      },
      export: {
        invoice: i.number_label,
        customer: i.business_name,
        contact,
        phone,
        reminder: reminder ? REMINDER_LABELS[reminder] : "None",
        call: call ? LEAD_CALL_OUTCOME_LABELS[call.outcome] : null,
      },
      cells: {
        invoice: (
          <div className="min-w-0">
            <Link href={`/invoices/${i.id}`} className="font-medium text-brand-link tabular-nums hover:underline">
              {i.number_label ?? "Invoice"}
            </Link>
            <div className="flex flex-wrap gap-1 pt-0.5">
              <StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>
              {i.reminders_paused ? <StatusBadge tone="neutral">Reminders paused</StatusBadge> : null}
            </div>
          </div>
        ),
        customer: (
          <div className="min-w-0 max-w-64 whitespace-normal">
            <Link
              href={i.order_id ? `/businesses/${i.business_id}?order=${i.order_id}` : `/businesses/${i.business_id}`}
              className="text-foreground hover:text-brand-link hover:underline"
            >
              {i.business_name}
            </Link>
            {i.order ? <div className="text-xs text-foreground-lighter">{i.order.order_label}</div> : null}
          </div>
        ),
        contact: (
          <div className="min-w-0 text-sm">
            <div>{contact ?? <span className="text-foreground-lighter">No contact</span>}</div>
            {phone ? (
              <a href={`tel:${phone}`} className="text-xs text-brand-link tabular-nums hover:underline">
                {phone}
              </a>
            ) : (
              <div className="text-xs text-foreground-lighter">No phone</div>
            )}
          </div>
        ),
        due: <span className="text-xs tabular-nums">{formatIsoDate(i.due_date)}</span>,
        overdue: (
          <span className={overdueDays > 0 ? "font-medium text-destructive tabular-nums" : "tabular-nums"}>
            {overdueDays > 0 ? `${n(overdueDays)} day${overdueDays === 1 ? "" : "s"}` : "Due today"}
          </span>
        ),
        outstanding: <span className="tabular-nums">{formatAudCents(amount)}</span>,
        reminder: reminder ? (
          <StatusBadge tone={reminder === "overdue_2" ? "critical" : reminder === "overdue_1" ? "warning" : "neutral"}>
            {REMINDER_LABELS[reminder]}
          </StatusBadge>
        ) : (
          <span className="text-xs text-foreground-lighter">None sent</span>
        ),
        call: call ? (
          <div className="text-xs">
            <div className="font-medium">{LEAD_CALL_OUTCOME_LABELS[call.outcome]}</div>
            <div className="text-foreground-lighter">
              <DateTime value={call.called_at} />
            </div>
          </div>
        ) : (
          <span className="text-xs text-foreground-lighter">Not called</span>
        ),
        actions: <LogCallDialog businessId={i.business_id} />,
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Follow-up calls"
        description="Unpaid invoices that are due or overdue, with who to call. Email reminders go out on their own (reminder, past-due notice, final notice); a call is the personal follow-up. Payments are recorded only from bank statements."
      >
        <StatCardGrid>
          {stats.map((s) => (
            <StatCard key={s.label} label={s.label} value={s.value} icon={s.icon} tone={s.tone} hint={s.hint} />
          ))}
        </StatCardGrid>
      </PageHeader>
      <DataTable
        noun="invoices"
        searchPlaceholder="Invoice, customer, contact, phone or reference"
        defaultSort={{ key: "overdue", dir: "desc" }}
        columns={[
          { key: "invoice", header: "Invoice", sortable: true },
          { key: "customer", header: "Customer", sortable: true },
          { key: "contact", header: "Who to call" },
          { key: "due", header: "Due", sortable: true, format: "date", hideBelow: "md" },
          { key: "overdue", header: "Overdue", align: "right", sortable: true, format: "count" },
          { key: "outstanding", header: "Outstanding", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "reminder", header: "Last reminder" },
          { key: "call", header: "Last call", sortable: true, hideBelow: "lg" },
          { key: "actions", header: "Actions", srOnlyHeader: true },
        ]}
        facets={[
          {
            key: "reminder",
            label: "Last reminder",
            allLabel: "Any reminder",
            options: [
              { value: "none", label: "None sent" },
              { value: "before_due", label: REMINDER_LABELS.before_due! },
              { value: "overdue_1", label: REMINDER_LABELS.overdue_1! },
              { value: "overdue_2", label: REMINDER_LABELS.overdue_2! },
            ],
          },
        ]}
        rows={rows}
        empty={
          <EmptyState
            icon={PhoneCallIcon}
            title="Nothing to follow up"
            description="No issued invoice is due or overdue. Invoices are due seven days after they are issued."
          />
        }
      />
    </>
  );
}
