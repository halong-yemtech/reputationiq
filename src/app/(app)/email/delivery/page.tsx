import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchDeliveryStats } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { wilsonInterval } from "@/lib/statistics/beta";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Delivery Monitoring" };

/** "4.0% (1.2–12%) of 50": a rate always with its interval and denominator. */
function rate(successes: number, trials: number): string {
  if (trials === 0) return "no data";
  const i = wilsonInterval(successes, trials);
  const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
  return i ? `${pct(successes / trials)} (${pct(i.low)}–${pct(i.high)}) of ${trials}` : "no data";
}

export default async function DeliveryPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.read")) return <AccessDenied permission="campaigns.read" />;
  const stats = await fetchDeliveryStats(await createClient(), org.organisation_id, 30);

  return (
    <>
      <PageHeader
        title="Delivery Monitoring"
        description={`Campaign email over the last ${stats.days} days. Rates show a 95% interval and the number of emails behind them. A suspended identity stops sending; traffic is never moved to another domain to get around a problem.`}
      />
      <Card>
        <CardHeader>
          <CardTitle>Sending identities</CardTitle>
          <CardDescription>
            Manage identities in <Link href="/admin/email" className="text-brand-link hover:underline">Email Settings</Link>.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {stats.by_identity.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No sending identities.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Identity</TableHead>
                  <TableHead className="text-right">Sent</TableHead>
                  <TableHead>Delivered</TableHead>
                  <TableHead>Hard bounces</TableHead>
                  <TableHead>Complaints</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stats.by_identity.map((r) => (
                  <TableRow key={r.identity_id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        {r.label}
                        <SyntheticBadge synthetic={r.is_synthetic} />
                      </div>
                      <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.sent}</TableCell>
                    <TableCell className="text-xs tabular-nums">{rate(r.delivered, r.sent)}</TableCell>
                    <TableCell className="text-xs tabular-nums">{rate(r.bounced_hard, r.sent)}</TableCell>
                    <TableCell className="text-xs tabular-nums">{rate(r.complained, r.sent)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Campaigns</CardTitle>
          <CardDescription>Replies and unsubscribes count businesses whose sequence stopped for that reason.</CardDescription>
        </CardHeader>
        <CardContent>
          {stats.by_campaign.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No campaigns.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campaign</TableHead>
                  <TableHead className="text-right">Businesses</TableHead>
                  <TableHead className="text-right">Sent</TableHead>
                  <TableHead>Delivered</TableHead>
                  <TableHead>Replied</TableHead>
                  <TableHead className="text-right">Unsubscribed</TableHead>
                  <TableHead className="text-right">Blocked</TableHead>
                  <TableHead className="text-right">Spent</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stats.by_campaign.map((r) => (
                  <TableRow key={r.campaign_id}>
                    <TableCell>
                      <Link href={`/email/campaigns/${r.campaign_id}`} className="text-brand-link hover:underline">
                        {r.name}
                      </Link>
                      <div>
                        <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.enrolled}
                      <div className="text-xs text-foreground-lighter">{r.active} active</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.sent}</TableCell>
                    <TableCell className="text-xs tabular-nums">{rate(r.delivered, r.sent)}</TableCell>
                    <TableCell className="text-xs tabular-nums">{rate(r.replied, r.enrolled)}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.unsubscribed}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.blocked}</TableCell>
                    <TableCell className="text-right text-xs tabular-nums">
                      {formatAudMicros(r.spent_micros)} / {formatAudMicros(r.budget_micros)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
