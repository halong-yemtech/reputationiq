import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchEmailCampaigns } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Campaigns" };

export default async function CampaignsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.read")) return <AccessDenied permission="campaigns.read" />;
  const campaigns = await fetchEmailCampaigns(await createClient(), org.organisation_id);

  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Outreach sequences to qualified, compliance-eligible leads with recorded consent. The first activation needs an administrator's approval; any material change needs it again."
        actions={
          can(org, "campaigns.manage") ? (
            <Button asChild>
              <Link href="/email/campaigns/new">
                <PlusIcon /> New campaign
              </Link>
            </Button>
          ) : null
        }
      />
      <Card>
        <CardContent>
          {campaigns.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No campaigns yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campaign</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Daily limit</TableHead>
                  <TableHead className="text-right">Budget</TableHead>
                  <TableHead>Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {campaigns.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Link href={`/email/campaigns/${c.id}`} className="font-medium text-brand-link hover:underline">
                          {c.name}
                        </Link>
                        <SyntheticBadge synthetic={c.is_synthetic} />
                      </div>
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
                      {c.pause_reason ? <div className="text-xs text-foreground-lighter">{humanise(c.pause_reason)}</div> : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.daily_send_limit}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudMicros(c.budget_micros)}</TableCell>
                    <TableCell>
                      <DateTime value={c.created_at} />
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
