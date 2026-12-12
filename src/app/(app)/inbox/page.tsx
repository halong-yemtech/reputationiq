import {
  ArchiveIcon,
  CircleAlertIcon,
  HandIcon,
  HourglassIcon,
  InboxIcon,
  MailQuestionIcon,
  MailWarningIcon,
  MessageSquareReplyIcon,
  MessagesSquareIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { ListAnalysis, ListStatistics, ListStatisticsSkeleton, preloadListStatistics } from "@/components/common/list-statistics";
import { FillPage, ListPanel } from "@/components/common/list-panel";
import { NameAvatar } from "@/components/common/name-avatar";
import { ListToolbar } from "@/components/common/list-toolbar";
import { PageHeader } from "@/components/common/page-header";
import { Pager } from "@/components/common/pager";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SortableHead } from "@/components/common/sortable-head";
import { ViewTabs } from "@/components/common/view-tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { decodeTimeCursor, encodeTimeCursor, fetchConversations, fetchUnmatchedInbound, INBOX_VIEWS, type InboxView } from "@/lib/data/queries";
import { INBOUND_CATEGORY_LABELS, type InboundCategory } from "@/lib/email/variables";
import { nextPageHref, pageNumber } from "@/lib/paging";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { sortDirSchema } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Unified Inbox" };

const VIEWS: Record<InboxView | "unmatched", { label: string; icon: LucideIcon }> = {
  all: { label: "All open", icon: InboxIcon },
  unread: { label: "Unread", icon: MailWarningIcon },
  needs_attention: { label: "Needs a person", icon: CircleAlertIcon },
  awaiting_us: { label: "New replies", icon: MessageSquareReplyIcon },
  awaiting_customer: { label: "Awaiting customer", icon: HourglassIcon },
  taken_over: { label: "Taken over", icon: HandIcon },
  closed: { label: "Closed", icon: ArchiveIcon },
  unmatched: { label: "Unmatched", icon: MailQuestionIcon },
};
const PAGE_SIZE = 50;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function InboxPage(props: PageProps<"/inbox">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "inbox.read")) return <AccessDenied permission="inbox.read" />;
  const raw = await props.searchParams;
  const viewParam = first(raw.view);
  const view: InboxView | "unmatched" =
    viewParam === "unmatched" ? "unmatched" : (INBOX_VIEWS as readonly string[]).includes(viewParam ?? "") ? (viewParam as InboxView) : "all";
  const q = first(raw.q)?.trim().slice(0, 120) || undefined;
  const dir = sortDirSchema.parse(first(raw.dir));
  const cursor = decodeTimeCursor(first(raw.cursor));
  preloadListStatistics("conversations", org.organisation_id, { view, q });
  const client = await createClient();
  const [page, unmatched] = await Promise.all([
    view === "unmatched" ? Promise.resolve(null) : fetchConversations(client, org.organisation_id, { view, q, dir, cursor }),
    view === "unmatched" ? fetchUnmatchedInbound(client, org.organisation_id) : Promise.resolve(null),
  ]);
  const link = (v: string) => {
    const p = new URLSearchParams();
    if (v !== "all") p.set("view", v);
    if (q && v !== "unmatched") p.set("q", q);
    const s = p.toString();
    return s ? `/inbox?${s}` : "/inbox";
  };
  const pageNo = cursor ? pageNumber(raw.page) : 1;
  const nextHref = page?.next_cursor
    ? nextPageHref("/inbox", { view: view !== "all" ? view : undefined, q, dir }, encodeTimeCursor(page.next_cursor), pageNo)
    : null;

  return (
    <FillPage when={Boolean(page)}>
      <PageHeader
        title="Unified Inbox"
        description="Every conversation with a business. A real reply stops automated follow-ups at once. Replies are sorted by rules for now; AI classification arrives with Phase 5."
        actions={
          view !== "unmatched" ? (
            <Suspense key={`${view}:${q ?? ""}`} fallback={null}>
              <ListAnalysis list="conversations" orgId={org.organisation_id} filtered={Boolean(q) || view !== "all"} filters={{ view, q }} />
            </Suspense>
          ) : null
        }
      >
        {view !== "unmatched" ? (
          <Suspense key={`${view}:${q ?? ""}`} fallback={<ListStatisticsSkeleton variant="hero" />}>
            <ListStatistics list="conversations" orgId={org.organisation_id} filtered={Boolean(q) || view !== "all"} filters={{ view, q }} variant="hero" />
          </Suspense>
        ) : null}
      </PageHeader>
      <ViewTabs
        label="Inbox views"
        value={view}
        tabs={[...INBOX_VIEWS, "unmatched" as const].map((v) => ({ value: v, label: VIEWS[v].label, icon: VIEWS[v].icon, href: link(v) }))}
      />
      {page ? (
        <ListPanel
        fill
          label="Conversations"
          toolbar={<ListToolbar searchPlaceholder="Business or address" />}
          footer={
            <Pager total={page.total} capped={page.total_capped} pageSize={PAGE_SIZE} shown={page.rows.length} nextHref={nextHref} noun="conversations" />
          }
        >
          {page.rows.length === 0 ? (
            <EmptyState
              icon={q ? MessagesSquareIcon : VIEWS[view].icon}
              title={q ? "No conversations match this search" : "No conversations here"}
              description={
                q
                  ? "Try a shorter search or another view."
                  : "Conversations start when a campaign email is sent or a business writes to one of our identities."
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Business</TableHead>
                  <TableHead className="hidden lg:table-cell">Subject</TableHead>
                  <TableHead>Last reply</TableHead>
                  <TableHead>Status</TableHead>
                  <SortableHead className="hidden md:table-cell">Updated</SortableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.rows.map((c) => {
                  const unread = c.unread_count > 0;
                  return (
                    <TableRow key={c.id}>
                      <TableCell className="max-w-72 min-w-60 whitespace-normal">
                        <div className="flex items-start gap-2.5">
                          <span className="relative shrink-0">
                            <NameAvatar name={c.business.display_name} />
                            {unread ? <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-brand ring-2 ring-card" /> : null}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <Link
                                href={`/inbox/${c.id}`}
                                className={cn("hover:text-brand-link hover:underline", unread ? "font-semibold text-foreground" : "font-medium text-foreground")}
                              >
                                {c.business.display_name}
                              </Link>
                            </div>
                            <div className="truncate text-xs text-foreground-lighter" title={c.contact_address}>{c.contact_address}</div>
                            <div className="truncate text-xs text-foreground-light lg:hidden">{c.subject ?? ""}</div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className={cn("hidden max-w-72 truncate lg:table-cell", unread && "font-medium text-foreground")}>
                        {c.subject ?? "—"}
                      </TableCell>
                      <TableCell className="text-xs">
                        {c.last_category ? (INBOUND_CATEGORY_LABELS[c.last_category as InboundCategory] ?? humanise(c.last_category)) : "—"}
                        {unread ? <div className="font-medium text-brand-link">{c.unread_count} unread</div> : null}
                      </TableCell>
                      <TableCell>
                        <StatusBadge tone={c.status === "needs_attention" ? "warning" : toneForStatus(c.status)}>
                          {c.status === "needs_attention" ? "Needs a person" : humanise(c.status)}
                        </StatusBadge>
                        {c.automation_paused ? (
                          <div className="mt-1 flex items-center gap-1 text-xs text-foreground-lighter">
                            <HandIcon className="size-3" aria-hidden /> Taken over
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden text-xs md:table-cell">
                        <DateTime value={c.last_message_at} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </ListPanel>
      ) : null}

      {unmatched ? (
        <SectionCard
          title="Unmatched inbound email"
          icon={MailQuestionIcon}
          description="Mail sent to one of our identities that could not be tied to a conversation (or matched more than one). Requests to change payment details are escalated even here."
        >
          {unmatched.length === 0 ? (
            <EmptyState icon={MailQuestionIcon} title="Nothing unmatched" description="Every inbound email was tied to a conversation." />
          ) : (
            <ul className="-mx-(--card-px) -my-(--card-py) divide-y">
              {unmatched.map((m) => (
                <li key={m.id} className="space-y-1 px-(--card-px) py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-mono text-xs text-foreground-light">{m.from_address}</span>
                      {m.category ? (
                        <StatusBadge tone={m.category === "potential_security_threat" ? "critical" : "neutral"}>
                          {INBOUND_CATEGORY_LABELS[m.category as InboundCategory] ?? m.category}
                        </StatusBadge>
                      ) : null}
                    </div>
                    <span className="text-xs text-foreground-lighter">
                      <DateTime value={m.received_at} />
                    </span>
                  </div>
                  <div className="font-medium text-foreground">{m.subject ?? "(no subject)"}</div>
                  {/* Inbound content is untrusted data: plain text only. */}
                  <p className="text-xs whitespace-pre-line break-words text-foreground-light">{m.text}</p>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      ) : null}
    </FillPage>
  );
}
