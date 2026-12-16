import { CalendarClockIcon, MailIcon, MegaphoneIcon, SendIcon, XIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { ListAnalysis, ListStatistics, ListStatisticsSkeleton, preloadListStatistics } from "@/components/common/list-statistics";
import { FillPage, ListPanel } from "@/components/common/list-panel";
import { ListToolbar } from "@/components/common/list-toolbar";
import { PageHeader } from "@/components/common/page-header";
import { Pager } from "@/components/common/pager";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SortableHead } from "@/components/common/sortable-head";
import { MessageActions } from "@/components/outreach/campaign-actions";
import { MessagePreviewButton } from "@/components/outreach/email-preview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { decodeTimeCursor, encodeTimeCursor, fetchEmailMessages } from "@/lib/data/queries";
import { nextPageHref, pageNumber } from "@/lib/paging";
import { createClient } from "@/lib/supabase/server";
import { isUuid, sortDirSchema } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";
import { emailPreviewConfig } from "@/server/email/preview-config";

export const metadata: Metadata = { title: "Email Queue" };

const STATUSES = ["all", "queued", "sending", "sent", "delivered", "bounced", "complained", "blocked", "cancelled", "failed"] as const;
const PAGE_SIZE = 50;
const PATH = "/email/queue";
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function EmailQueuePage(props: PageProps<"/email/queue">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.read")) return <AccessDenied permission="campaigns.read" />;
  const raw = await props.searchParams;
  const statusParam = first(raw.status);
  const status = (STATUSES as readonly string[]).includes(statusParam ?? "") ? (statusParam as (typeof STATUSES)[number]) : "all";
  const campaignParam = first(raw.campaign_id);
  const campaignId = campaignParam && isUuid(campaignParam) ? campaignParam : undefined;
  const dir = sortDirSchema.parse(first(raw.dir));
  const cursor = decodeTimeCursor(first(raw.cursor));
  preloadListStatistics("email_messages", org.organisation_id, { status, campaign_id: campaignId });
  const page = await fetchEmailMessages(await createClient(), org.organisation_id, { status, campaign_id: campaignId, dir, cursor });
  const canManage = can(org, "campaigns.manage");
  const previewSettings = emailPreviewConfig();
  const pageNo = cursor ? pageNumber(raw.page) : 1;
  const nextHref = nextPageHref(
    PATH,
    { status: status !== "all" ? status : undefined, campaign_id: campaignId, dir },
    page.next_cursor ? encodeTimeCursor({ at: page.next_cursor.created_at, id: page.next_cursor.id }) : null,
    pageNo,
  );
  const campaignName = campaignId ? page.rows.find((m) => m.campaign_id === campaignId)?.campaign_name : undefined;
  const filtering = status !== "all" || Boolean(campaignId);

  return (
    <FillPage>
      <PageHeader
        title="Email Queue"
        description="Every outbound email and where it stands. Blocked emails wait for a person: the reason says what to fix."
        meta={
          campaignId ? (
            <Badge variant="outline" className="gap-1.5">
              <MegaphoneIcon aria-hidden />
              {campaignName ?? "One campaign"}
            </Badge>
          ) : null
        }
        actions={
          <>
            <Suspense key={`${status}:${campaignId ?? ""}`} fallback={null}>
              <ListAnalysis list="email_messages" noun="emails" orgId={org.organisation_id} filtered={filtering} filters={{ status, campaign_id: campaignId }} />
            </Suspense>
            <Button variant="outline" asChild>
              <Link href="/email/delivery">
                <MailIcon /> Delivery monitoring
              </Link>
            </Button>
          </>
        }
      >
        <Suspense key={`${status}:${campaignId ?? ""}`} fallback={<ListStatisticsSkeleton variant="hero" />}>
          <ListStatistics
            list="email_messages"
            noun="emails"
            orgId={org.organisation_id}
            filtered={filtering}
            filters={{ status, campaign_id: campaignId }}
            variant="hero"
          />
        </Suspense>
      </PageHeader>
      <ListPanel
        fill
        label="Emails"
        toolbar={
          <ListToolbar
            searchParam={null}
            filters={[
              {
                param: "status",
                label: "Status",
                allLabel: "Any status",
                defaultValue: "all",
                options: STATUSES.map((s) => ({ value: s, label: s === "all" ? "Any status" : humanise(s) })),
              },
            ]}
            actions={
              campaignId ? (
                <Button variant="ghost" size="sm" className="h-9" asChild>
                  <Link href={status !== "all" ? `${PATH}?status=${status}` : PATH}>
                    <XIcon /> All campaigns
                  </Link>
                </Button>
              ) : null
            }
          />
        }
        footer={
          <Pager total={page.total} capped={page.total_capped} pageSize={PAGE_SIZE} shown={page.rows.length} nextHref={nextHref} noun="emails" />
        }
      >
        {page.rows.length === 0 ? (
          <EmptyState
            icon={SendIcon}
            title={filtering ? "No emails match" : "No emails yet"}
            description={
              filtering
                ? "Choose another status or show every campaign."
                : "Emails appear here once an approved campaign starts sending, or when staff reply from the inbox."
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Recipient</TableHead>
                <TableHead>Status</TableHead>
                <SortableHead className="hidden md:table-cell">When</SortableHead>
                <TableHead className="sr-only">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.rows.map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="max-w-72 whitespace-normal">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">
                        {m.subject ?? (m.kind === "campaign" ? `Step ${m.step_number}` : humanise(m.kind))}
                      </span>
                      {m.is_test ? <StatusBadge tone="info">Test</StatusBadge> : null}
                    </div>
                    <div className="text-xs text-foreground-lighter">
                      {m.campaign_name ? (
                        <Link href={`/email/campaigns/${m.campaign_id}`} className="hover:text-brand-link hover:underline">
                          {m.campaign_name}
                        </Link>
                      ) : (
                        humanise(m.kind)
                      )}
                      {m.step_number ? ` · step ${m.step_number}` : ""}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-64 min-w-52 whitespace-normal text-xs">
                    {m.conversation_id ? (
                      <Link href={`/inbox/${m.conversation_id}`} className="text-sm text-foreground hover:text-brand-link hover:underline">
                        {m.business_name ?? m.to_address}
                      </Link>
                    ) : (
                      <span className="text-sm">{m.business_name ?? ""}</span>
                    )}
                    <div className="truncate text-foreground-lighter" title={m.to_address}>
                      {m.is_test ? "Intended: " : ""}
                      {m.to_address}
                    </div>
                    {m.is_test ? (
                      <div className="truncate text-foreground-lighter" title={m.test_inbox_address ?? undefined}>
                        {m.test_inbox_address ? `Delivered to the test inbox, ${m.test_inbox_address}` : "Goes to the test inbox"}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-normal">
                    <StatusBadge tone={toneForStatus(m.status === "bounced" || m.status === "complained" ? "failed" : m.status)}>
                      {humanise(m.status)}
                      {m.bounce_type ? ` (${m.bounce_type})` : ""}
                    </StatusBadge>
                    {m.block_reason ? (
                      <div className="mt-1 text-xs text-destructive">
                        {humanise(m.block_reason)}
                        {m.block_detail ? `: ${m.block_detail}` : ""}
                      </div>
                    ) : null}
                    {m.waiting_reason ? <div className="mt-1 text-xs text-foreground-light">{m.waiting_reason}</div> : null}
                    {m.cancelled_reason ? <div className="mt-1 text-xs text-foreground-lighter">{m.cancelled_reason}</div> : null}
                    {m.open_count > 0 || m.click_count > 0 ? (
                      <div className="mt-1 text-xs text-foreground-light">
                        {m.open_count > 0 ? `Opened ${m.open_count}×` : ""}
                        {m.open_count > 0 && m.click_count > 0 ? " · " : ""}
                        {m.click_count > 0 ? `Clicked ${m.click_count}×` : ""}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden text-xs md:table-cell">
                    <span className="inline-flex items-center gap-1.5">
                      {m.sent_at ? (
                        <>
                          <SendIcon className="size-3 text-foreground-lighter" aria-hidden />
                          Sent <DateTime value={m.sent_at} />
                        </>
                      ) : (
                        <>
                          <CalendarClockIcon className="size-3 text-foreground-lighter" aria-hidden />
                          Due <DateTime value={m.send_after} />
                        </>
                      )}
                    </span>
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <MessagePreviewButton messageId={m.id} settings={previewSettings} />
                      {canManage ? <MessageActions messageId={m.id} status={m.status} /> : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </ListPanel>
    </FillPage>
  );
}
