import { CircleCheckIcon, DatabaseIcon, InfoIcon, MailCheckIcon, MailIcon, SettingsIcon, TriangleAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { ViewTabs } from "@/components/common/view-tabs";
import { GoogleEmailActions, type GoogleEmailPermissions } from "@/components/orders/google-email-actions";
import { GoogleEmailStatusBadge, GoogleKindBadge, GoogleMatchBadge } from "@/components/orders/google-email-status";
import { TestBadge } from "@/components/orders/order-status";
import { Button } from "@/components/ui/button";
import { fetchGoogleEmailSettings, fetchGoogleReportEmails, reportedItemsOf, type GoogleEmailRow } from "@/lib/data/google-emails";
import { fetchProfileNames } from "@/lib/data/queries";
import { GOOGLE_EMAIL_KIND_LABELS, GOOGLE_EMAIL_KINDS, GOOGLE_EMAIL_STATUS_LABELS } from "@/lib/google/report-email";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Google emails" };

/*
 * Google's emails about the reviews we reported (owner decisions of 2026-12-17). The owner's
 * Gmail forwards them to a MailerSend inbound route; the CRM reads each one, matches it to a
 * report and suggests what Google decided. Nothing changes until a person confirms it here (or in
 * the customer file): the review's status, and so any invoice, follow that confirmation only.
 */

const VIEWS = {
  pending: { label: "To confirm" },
  info: { label: "For information" },
  confirmed: { label: "Confirmed" },
  dismissed: { label: "Dismissed" },
  all: { label: "All" },
} as const;
type View = keyof typeof VIEWS;

const EMPTY_COPY: Record<View, { title: string; description: string }> = {
  pending: {
    title: "Nothing to confirm",
    description: "When Google emails a decision about a review you reported, it waits here for you to confirm it.",
  },
  info: { title: "No updates from Google", description: "Google's acknowledgements, \u201cunder review\u201d notes and requests for information appear here." },
  confirmed: { title: "Nothing confirmed yet", description: "Emails whose decision you recorded appear here." },
  dismissed: { title: "Nothing dismissed", description: "Emails you set aside (duplicates, unrelated mail) appear here." },
  all: { title: "No Google emails yet", description: "Google's emails about your review reports arrive here once Gmail forwards them." },
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");
const orderHref = (o: { id: string; business_id: string }) => `/businesses/${o.business_id}?order=${o.id}`;

export default async function GoogleEmailsPage(props: PageProps<"/cases/google-emails">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "orders.read")) return <AccessDenied permission="orders.read" />;
  const param = first((await props.searchParams).view) ?? "pending";
  const view: View = param in VIEWS ? (param as View) : "pending";
  const canSettings = can(org, "email.settings");

  const client = await createClient();
  const [data, settings] = await Promise.all([
    fetchGoogleReportEmails(client, org.organisation_id),
    canSettings ? fetchGoogleEmailSettings(client, org.organisation_id).catch(() => null) : Promise.resolve(null),
  ]);

  const header = (children?: ReactNode) => (
    <PageHeader
      title="Google emails"
      description="Google's emails about the reviews you reported, read and matched to the order. The CRM only suggests what Google decided: confirm it here and the review's status (and its invoice) follows."
      actions={
        canSettings ? (
          <Button asChild variant="outline" size="sm">
            <Link href="/admin/email#google-report-emails">
              <SettingsIcon /> Set up forwarding
            </Link>
          </Button>
        ) : undefined
      }
    >
      {children}
    </PageHeader>
  );

  if (!data) {
    return (
      <>
        {header()}
        <SectionCard title="Google emails are not available yet" icon={DatabaseIcon}>
          <EmptyState
            icon={DatabaseIcon}
            className="py-10"
            title="The database needs an update"
            description="This page needs the Google report emails migration (20261218000100). Once it is applied, Google's emails appear here. Nothing else is affected."
          />
        </SectionCard>
      </>
    );
  }

  const permissions: GoogleEmailPermissions = {
    verify: can(org, "cases.verify"),
    manage: can(org, "orders.manage"),
    report: can(org, "cases.manage"),
  };
  const names = Object.fromEntries(
    await fetchProfileNames(client, data.emails.flatMap((e) => (e.decided_by ? [e.decided_by] : []))).catch(() => new Map<string, string>()),
  );
  const inView = (e: GoogleEmailRow) => view === "all" || e.status === view;
  const rows = data.emails.filter(inView);
  const notSetUp = settings?.available === true && !settings.settings?.inbound_address;
  const { counts } = data;

  return (
    <>
      {header(
        <StatCardGrid>
          <StatCard
            label="To confirm"
            value={n(counts.pending)}
            tone={counts.pending ? "warning" : "default"}
            hint="Google's decisions waiting for you"
            href="/cases/google-emails"
          />
          <StatCard
            label="Need matching"
            value={n(counts.unmatched)}
            tone={counts.unmatched ? "warning" : "default"}
            hint="Assign them to a report"
            href="/cases/google-emails?view=all"
          />
          <StatCard
            label="Google needs information"
            value={n(counts.needs_info)}
            tone={counts.needs_info ? "warning" : "default"}
            hint="Reply to Google, then dismiss"
            href="/cases/google-emails?view=info"
          />
          <StatCard
            label="Last email"
            value={data.last_received_at ? <DateTime value={data.last_received_at} /> : "None yet"}
            hint={`${n(counts.total)} received in all`}
          />
        </StatCardGrid>,
      )}

      {notSetUp ? (
        <SectionCard
          title="Forwarding is not set up"
          icon={TriangleAlertIcon}
          description="Add the MailerSend inbound route's address in Settings › Email, then forward Google's emails to it from Gmail."
          actions={
            <Button asChild size="sm">
              <Link href="/admin/email#google-report-emails">
                <SettingsIcon /> Open Settings › Email
              </Link>
            </Button>
          }
        >
          <p className="text-sm text-foreground-light">
            Until then, Google&apos;s emails stay in Gmail and you record its decisions by hand in each order.
          </p>
        </SectionCard>
      ) : null}

      <ViewTabs
        label="Google email views"
        value={view}
        tabs={(Object.keys(VIEWS) as View[]).map((v) => ({
          value: v,
          label: VIEWS[v].label,
          href: v === "pending" ? "/cases/google-emails" : `/cases/google-emails?view=${v}`,
          count: v === "all" ? counts.total : counts[v],
        }))}
      />

      <DataTable
        noun="emails"
        searchPlaceholder="Subject, reference, order, business or reviewer"
        columns={[
          { key: "received", header: "Received", sortable: true, format: "date" },
          { key: "email", header: "Email" },
          { key: "says", header: "Google says", sortable: true },
          { key: "order", header: "Order", sortable: true },
          { key: "match", header: "Match", hideBelow: "lg" },
          { key: "status", header: "Status", sortable: true, hidden: view !== "all" },
          { key: "actions", header: "Actions", srOnlyHeader: true, align: "right", className: "w-px" },
        ]}
        facets={[
          {
            key: "says",
            label: "Google says",
            allLabel: "Anything",
            options: GOOGLE_EMAIL_KINDS.filter((k) => rows.some((e) => e.kind === k)).map((k) => ({ value: k, label: GOOGLE_EMAIL_KIND_LABELS[k] })),
          },
          {
            key: "match",
            label: "Match",
            allLabel: "Matched or not",
            options: [
              { value: "matched", label: "Matched to an order" },
              { value: "unmatched", label: "Needs matching" },
            ].filter((o) => rows.some((e) => (e.order ? "matched" : "unmatched") === o.value)),
          },
        ].filter((f) => f.options.length > 1)}
        rows={rows.map((e): DataRow => {
          const decidedBy = e.decided_by ? names[e.decided_by] : undefined;
          return {
            id: e.id,
            search: [
              e.subject,
              e.from_address,
              e.references.join(" "),
              e.order?.order_label,
              e.order?.business_name,
              e.hints.business_name,
              e.hints.reviewer_name,
            ]
              .filter(Boolean)
              .join(" "),
            facets: { says: e.kind, match: e.order ? "matched" : "unmatched" },
            sort: { received: e.received_at, says: GOOGLE_EMAIL_KIND_LABELS[e.kind], order: e.order?.order_label ?? null, status: e.status },
            export: {
              email: e.subject ?? "",
              says: GOOGLE_EMAIL_KIND_LABELS[e.kind],
              order: e.order?.order_label ?? "",
              status: GOOGLE_EMAIL_STATUS_LABELS[e.status],
            },
            cells: {
              received: <DateTime value={e.received_at} />,
              email: (
                <div className="max-w-md min-w-60 space-y-0.5 whitespace-normal">
                  <div className="line-clamp-1 font-medium text-foreground">{e.subject || "No subject"}</div>
                  {e.snippet ? <div className="line-clamp-2 text-xs text-foreground-lighter">{e.snippet}</div> : null}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                    {e.references.length > 0 ? (
                      <span className="font-mono text-foreground-light">{e.references.join(", ")}</span>
                    ) : null}
                    {!e.google_sender ? (
                      <span className="inline-flex items-center gap-1 text-warning">
                        <TriangleAlertIcon className="size-3" aria-hidden /> Not from a Google address
                      </span>
                    ) : null}
                    {e.is_test ? <TestBadge /> : null}
                  </div>
                </div>
              ),
              says: <GoogleKindBadge kind={e.kind} />,
              order: e.order ? (
                <div className="min-w-0">
                  <Link href={orderHref(e.order)} className="font-medium text-brand-link tabular-nums hover:underline">
                    {e.order.order_label}
                  </Link>
                  <div className="max-w-48 truncate text-xs text-foreground-lighter">
                    {e.order.business_name ?? "Unknown business"}
                    {e.report ? ` · part ${e.report.part}` : ""}
                  </div>
                </div>
              ) : (
                <div className="max-w-52 space-y-0.5 text-xs whitespace-normal text-foreground-lighter">
                  <span className="font-medium text-warning">Not matched</span>
                  {e.hints.business_name || e.hints.reviewer_name ? (
                    <div className="truncate">{[e.hints.business_name, e.hints.reviewer_name].filter(Boolean).join(" · ")}</div>
                  ) : null}
                </div>
              ),
              match: (
                <div className="max-w-56 space-y-1 text-xs whitespace-normal">
                  <GoogleMatchBadge method={e.match_method} />
                  {!e.order && e.match_note ? <div className="text-foreground-lighter">{e.match_note}</div> : null}
                </div>
              ),
              status: (
                <div className="max-w-56 space-y-1 text-xs whitespace-normal">
                  <GoogleEmailStatusBadge status={e.status} />
                  {e.decided_at ? (
                    <div className="text-foreground-lighter">
                      {e.status === "confirmed" ? `${e.confirmed_outcome === "removed" ? "Removed" : "Stays online"}, ` : ""}
                      <DateTime value={e.decided_at} />
                      {decidedBy ? ` by ${decidedBy}` : ""}
                    </div>
                  ) : null}
                  {e.decision_note ? <div className="line-clamp-2 text-foreground-lighter">{e.decision_note}</div> : null}
                </div>
              ),
              actions: (
                <GoogleEmailActions
                  email={e}
                  items={reportedItemsOf(data, e.order?.id)}
                  reports={data.open_reports}
                  can={permissions}
                />
              ),
            },
          };
        })}
        defaultSort={{ key: "received", dir: view === "pending" ? "asc" : "desc" }}
        empty={
          <EmptyState
            icon={view === "confirmed" ? CircleCheckIcon : view === "pending" ? MailCheckIcon : MailIcon}
            title={EMPTY_COPY[view].title}
            description={EMPTY_COPY[view].description}
          />
        }
      />

      <SectionCard title="How Google emails work" icon={InfoIcon}>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-foreground-light">
          <li>
            Gmail forwards Google&apos;s emails about review reports to the CRM
            {canSettings ? (
              <>
                {" "}
                (set up in{" "}
                <Link href="/admin/email#google-report-emails" className="text-brand-link hover:underline">
                  Settings › Email
                </Link>
                )
              </>
            ) : null}
            . Each one is read and matched to its report: by Google&apos;s reference, or by the business and the reviewer&apos;s name.
          </li>
          <li>
            A decision (&ldquo;removed&rdquo; or &ldquo;kept&rdquo;) waits under <strong className="font-medium text-foreground">To confirm</strong>.
            Read it, tick the reviews it is about and confirm. Only then does each review&apos;s status change, with the email recorded as the
            evidence.
          </li>
          <li>
            An email the CRM cannot match waits for you to assign it to a report. Save Google&apos;s reference on the report so its later emails
            match at once.
          </li>
          <li>
            Acknowledgements, &ldquo;under review&rdquo; notes and requests for information are for information. When Google asks for more,
            reply to Google, then dismiss the email.
          </li>
          <li>A review that simply disappears is never counted as removed: removals need Google&apos;s decision or the customer&apos;s confirmation.</li>
        </ol>
      </SectionCard>
    </>
  );
}
