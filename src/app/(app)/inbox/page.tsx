import { ChevronRightIcon, SearchIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { decodeTimeCursor, encodeTimeCursor, fetchConversations, fetchUnmatchedInbound, INBOX_VIEWS, type InboxView } from "@/lib/data/queries";
import { INBOUND_CATEGORY_LABELS, type InboundCategory } from "@/lib/email/variables";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Unified Inbox" };

const VIEW_LABELS: Record<InboxView, string> = {
  all: "All open",
  unread: "Unread",
  needs_attention: "Needs a person",
  awaiting_us: "New replies",
  awaiting_customer: "Awaiting customer",
  taken_over: "Taken over",
  closed: "Closed",
};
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
  const cursor = decodeTimeCursor(first(raw.cursor));
  const client = await createClient();
  const [page, unmatched] = await Promise.all([
    view === "unmatched" ? Promise.resolve(null) : fetchConversations(client, org.organisation_id, { view, q, cursor }),
    view === "unmatched" ? fetchUnmatchedInbound(client, org.organisation_id) : Promise.resolve(null),
  ]);
  const link = (v: string, c?: string) => {
    const p = new URLSearchParams();
    if (v !== "all") p.set("view", v);
    if (q) p.set("q", q);
    if (c) p.set("cursor", c);
    const s = p.toString();
    return s ? `/inbox?${s}` : "/inbox";
  };

  return (
    <>
      <PageHeader
        title="Unified Inbox"
        description="Every conversation with a business. A real reply stops automated follow-ups at once. Replies are sorted by rules for now; AI classification arrives with Phase 5."
      />
      <nav aria-label="Inbox views" className="flex flex-wrap gap-1">
        {[...INBOX_VIEWS, "unmatched" as const].map((v) => (
          <Button key={v} asChild size="sm" variant={v === view ? "default" : "ghost"}>
            <Link href={link(v)} aria-current={v === view ? "page" : undefined}>
              {v === "unmatched" ? "Unmatched" : VIEW_LABELS[v]}
            </Link>
          </Button>
        ))}
      </nav>
      {view !== "unmatched" ? (
        <form method="get" action="/inbox" className="flex max-w-md gap-2">
          {view !== "all" ? <input type="hidden" name="view" value={view} /> : null}
          <label htmlFor="inbox-q" className="sr-only">
            Search
          </label>
          <Input id="inbox-q" name="q" defaultValue={q ?? ""} placeholder="Business or address" />
          <Button type="submit" variant="outline">
            <SearchIcon /> Search
          </Button>
        </form>
      ) : null}

      {page ? (
        <Card>
          <CardContent>
            {page.rows.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">No conversations here.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Business</TableHead>
                    <TableHead>Subject</TableHead>
                    <TableHead>Last reply</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Updated</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.rows.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className={cn("max-w-56 whitespace-normal", c.unread_count > 0 && "font-semibold")}>
                        <div className="flex flex-wrap items-center gap-2">
                          <Link href={`/inbox/${c.id}`} className="text-brand-link hover:underline">
                            {c.business.display_name}
                          </Link>
                          <SyntheticBadge synthetic={c.is_synthetic} />
                        </div>
                        <div className="font-mono text-xs font-normal text-foreground-lighter">{c.contact_address}</div>
                      </TableCell>
                      <TableCell className="max-w-72 truncate">{c.subject ?? "—"}</TableCell>
                      <TableCell className="text-xs">
                        {c.last_category ? INBOUND_CATEGORY_LABELS[c.last_category as InboundCategory] ?? humanise(c.last_category) : "—"}
                        {c.unread_count > 0 ? <div className="text-brand-link">{c.unread_count} unread</div> : null}
                      </TableCell>
                      <TableCell>
                        <StatusBadge tone={c.status === "needs_attention" ? "warning" : toneForStatus(c.status)}>
                          {c.status === "needs_attention" ? "Needs a person" : humanise(c.status)}
                        </StatusBadge>
                        {c.automation_paused ? <div className="text-xs text-foreground-lighter">Taken over</div> : null}
                      </TableCell>
                      <TableCell>
                        <DateTime value={c.last_message_at} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      ) : null}

      {unmatched ? (
        <Card>
          <CardHeader>
            <CardTitle>Unmatched inbound email</CardTitle>
            <CardDescription>
              Mail sent to one of our identities that could not be tied to a conversation (or matched more than one). Requests to change
              payment details are escalated even here.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {unmatched.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">Nothing unmatched.</p>
            ) : (
              <Table>
                <TableBody>
                  {unmatched.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="max-w-xl whitespace-normal">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="font-mono text-xs">{m.from_address}</span>
                          <SyntheticBadge synthetic={m.is_synthetic} />
                          {m.category ? (
                            <StatusBadge tone={m.category === "potential_security_threat" ? "critical" : "neutral"}>
                              {INBOUND_CATEGORY_LABELS[m.category as InboundCategory] ?? m.category}
                            </StatusBadge>
                          ) : null}
                        </div>
                        <div className="font-medium">{m.subject ?? "(no subject)"}</div>
                        <p className="whitespace-pre-line text-xs text-foreground-light">{m.text}</p>
                      </TableCell>
                      <TableCell>
                        <DateTime value={m.received_at} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      ) : null}

      {page?.next_cursor ? (
        <div className="flex justify-end">
          <Button variant="outline" asChild>
            <Link href={link(view, encodeTimeCursor(page.next_cursor))}>
              Next page <ChevronRightIcon />
            </Link>
          </Button>
        </div>
      ) : null}
    </>
  );
}
