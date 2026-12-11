import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { IdentityDialog, IdentityStatusActions } from "@/components/outreach/admin-forms";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchSendingIdentities } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Email Settings" };

export default async function EmailSettingsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "email.settings")) return <AccessDenied permission="email.settings" />;
  const identities = await fetchSendingIdentities(await createClient(), org.organisation_id);
  const unsubscribeReady = Boolean(process.env.UNSUBSCRIBE_TOKEN_SECRET && process.env.APP_BASE_URL);
  const webhookReady = Boolean(process.env.EMAIL_WEBHOOK_SECRET);

  return (
    <>
      <PageHeader
        title="Email Settings"
        description="Approved sending identities. Only the simulated provider exists: no real email can be sent until you select a provider, its terms are reviewed and live sending is explicitly approved."
        actions={<IdentityDialog organisationId={org.organisation_id} />}
      />
      {!unsubscribeReady || !webhookReady ? (
        <Alert>
          <AlertTitle>Configuration needed</AlertTitle>
          <AlertDescription>
            {!unsubscribeReady
              ? "UNSUBSCRIBE_TOKEN_SECRET and APP_BASE_URL are not set, so commercial email is blocked (no unsubscribe link can be built). "
              : ""}
            {!webhookReady ? "EMAIL_WEBHOOK_SECRET is not set, so the email webhook refuses events." : ""}
          </AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardContent>
          {identities.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No sending identities yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Identity</TableHead>
                  <TableHead>Sender identification</TableHead>
                  <TableHead>Domain checks</TableHead>
                  <TableHead>Limits</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="sr-only">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {identities.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell className="max-w-64 whitespace-normal">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{i.label}</span>
                        <SyntheticBadge synthetic={i.is_synthetic} />
                      </div>
                      <div className="font-mono text-xs">
                        {i.from_name} &lt;{i.from_address}&gt;
                      </div>
                      <div className="text-xs text-foreground-lighter">
                        {humanise(i.provider_key)} · replies to reply+…@{i.reply_domain}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal text-xs">
                      {i.company_name}
                      {i.company_abn ? ` (ABN ${i.company_abn})` : ""}
                      <div className="text-foreground-lighter">{i.postal_address}</div>
                    </TableCell>
                    <TableCell className="text-xs">
                      {i.provider_key === "simulated"
                        ? "Not applicable (simulated)"
                        : ["SPF", "DKIM", "DMARC"]
                            .map((n, k) => `${n} ${[i.spf_verified, i.dkim_verified, i.dmarc_verified][k] ? "verified" : "not verified"}`)
                            .join(" · ")}
                    </TableCell>
                    <TableCell className="text-xs tabular-nums">
                      {i.daily_limit}/day · {i.per_minute_limit}/min
                      <div className="text-foreground-lighter">{formatAudMicros(i.cost_micros_per_email)} per email</div>
                    </TableCell>
                    <TableCell className="max-w-48 whitespace-normal">
                      <StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>
                      {i.status_reason ? <div className="text-xs text-foreground-lighter">{i.status_reason}</div> : null}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {i.status !== "retired" ? <IdentityDialog organisationId={org.organisation_id} identity={i} /> : null}
                        <IdentityStatusActions identity={i} />
                      </div>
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
