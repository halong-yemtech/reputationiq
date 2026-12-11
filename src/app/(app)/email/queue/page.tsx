import { ChevronRightIcon, SearchIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { MessageActions } from "@/components/outreach/campaign-actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { decodeTimeCursor, encodeTimeCursor, fetchEmailMessages } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Email Queue" };

const STATUSES = ["all", "queued", "sending", "sent", "delivered", "bounced", "complained", "blocked", "cancelled", "failed"] as const;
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
  const cursor = decodeTimeCursor(first(raw.cursor));
  const page = await fetchEmailMessages(await createClient(), org.organisation_id, { status, campaign_id: campaignId, cursor });
  const canManage = can(org, "campaigns.manage");
  const href = (c?: string) => {
    const p = new URLSearchParams();
    if (status !== "all") p.set("status", status);
    if (campaignId) p.set("campaign_id", campaignId);
    if (c) p.set("cursor", c);
    const s = p.toString();
    return s ? `/email/queue?${s}` : "/email/queue";
  };

  return (
    <>
      <PageHeader
        title="Email Queue"
        description="Every outbound email and where it stands. Blocked emails wait for a person: the reason says what to fix."
      />
      <form method="get" action="/email/queue" className="flex flex-wrap items-end gap-2">
        {campaignId ? <input type="hidden" name="campaign_id" value={campaignId} /> : null}
        <Select name="status" defaultValue={status}>
          <SelectTrigger className="w-44" aria-label="Status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {s === "all" ? "Any status" : humanise(s)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="submit" variant="outline">
          <SearchIcon /> Filter
        </Button>
        {campaignId ? (
          <Button variant="ghost" asChild>
            <Link href="/email/queue">All campaigns</Link>
          </Button>
        ) : null}
      </form>
      <Card>
        <CardContent>
          {page.rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No emails match.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Recipient</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>When</TableHead>
                  {canManage ? <TableHead className="sr-only">Actions</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.rows.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="max-w-72 whitespace-normal">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{m.subject ?? (m.kind === "campaign" ? `Step ${m.step_number}` : humanise(m.kind))}</span>
                        <SyntheticBadge synthetic={m.is_synthetic} />
                      </div>
                      <div className="text-xs text-foreground-lighter">
                        {m.campaign_name ? (
                          <Link href={`/email/campaigns/${m.campaign_id}`} className="hover:underline">
                            {m.campaign_name}
                          </Link>
                        ) : (
                          humanise(m.kind)
                        )}
                        {m.step_number ? ` · step ${m.step_number}` : ""}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-56 whitespace-normal text-xs">
                      {m.conversation_id ? (
                        <Link href={`/inbox/${m.conversation_id}`} className="text-brand-link hover:underline">
                          {m.business_name ?? m.to_address}
                        </Link>
                      ) : (
                        (m.business_name ?? "")
                      )}
                      <div className="font-mono text-foreground-lighter">{m.to_address}</div>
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
                    </TableCell>
                    <TableCell className="text-xs">
                      {m.sent_at ? (
                        <>
                          Sent <DateTime value={m.sent_at} />
                        </>
                      ) : (
                        <>
                          Due <DateTime value={m.send_after} />
                        </>
                      )}
                    </TableCell>
                    {canManage ? (
                      <TableCell>
                        <MessageActions messageId={m.id} status={m.status} />
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <div className="flex justify-end gap-2">
        {cursor ? (
          <Button variant="outline" asChild>
            <Link href={href()}>First page</Link>
          </Button>
        ) : null}
        {page.next_cursor ? (
          <Button variant="outline" asChild>
            <Link href={href(encodeTimeCursor({ at: page.next_cursor.created_at, id: page.next_cursor.id }))}>
              Next page <ChevronRightIcon />
            </Link>
          </Button>
        ) : null}
      </div>
    </>
  );
}
