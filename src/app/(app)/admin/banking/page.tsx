import { ShieldAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { BankingDecisionButtons, BankingProposalForm, MfaPanel } from "@/components/finance/banking";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchBankingSettings, fetchProfileNames, type BankingVersion } from "@/lib/data/queries";
import { formatAbn } from "@/lib/identity/abn";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Banking Settings" };

const formatBsb = (bsb: string) => (/^\d{6}$/.test(bsb) ? `${bsb.slice(0, 3)}-${bsb.slice(3)}` : bsb);
const mask = (digits: string) => `••• ${digits.slice(-3)}`;
const LIVE = new Set(["proposed", "approved", "active"]);

function Details({ v }: { v: BankingVersion }) {
  const full = LIVE.has(v.status);
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-3">
      <div>
        <dt className="text-xs text-foreground-lighter">Bank</dt>
        <dd>{v.bank_name}</dd>
      </div>
      <div>
        <dt className="text-xs text-foreground-lighter">Account name</dt>
        <dd>{v.account_name}</dd>
      </div>
      <div>
        <dt className="text-xs text-foreground-lighter">BSB and account</dt>
        <dd className="font-mono">
          {full ? formatBsb(v.bsb) : mask(v.bsb)} · {full ? v.account_number : mask(v.account_number)}
        </dd>
      </div>
      <div>
        <dt className="text-xs text-foreground-lighter">Business</dt>
        <dd>{v.business_name}</dd>
      </div>
      <div>
        <dt className="text-xs text-foreground-lighter">ABN</dt>
        <dd>{formatAbn(v.abn)}</dd>
      </div>
      <div>
        <dt className="text-xs text-foreground-lighter">Payment terms</dt>
        <dd>{v.default_payment_terms_days} days</dd>
      </div>
      {v.business_address ? (
        <div className="sm:col-span-3">
          <dt className="text-xs text-foreground-lighter">Address</dt>
          <dd>{v.business_address}</dd>
        </div>
      ) : null}
      {v.payment_instructions ? (
        <div className="sm:col-span-3">
          <dt className="text-xs text-foreground-lighter">Payment instructions</dt>
          <dd>{v.payment_instructions}</dd>
        </div>
      ) : null}
    </dl>
  );
}

export default async function BankingSettingsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "banking.manage")) return <AccessDenied permission="banking.manage" />;
  const client = await createClient();
  const settings = await fetchBankingSettings(client, org.organisation_id);
  const names = await fetchProfileNames(
    client,
    settings.versions.flatMap((v) => [v.proposed_by, v.decided_by]).filter((id): id is string => Boolean(id)),
  );
  const who = (id: string | null) => (id ? (names.get(id) ?? "Former member") : "—");
  const active = settings.versions.find((v) => v.status === "active");
  const waiting = settings.versions.filter((v) => v.status === "proposed" || v.status === "approved");
  const history = settings.versions.filter((v) => !LIVE.has(v.status));
  const verified = settings.session_aal === "aal2";
  const base = waiting[0] ?? active;

  return (
    <>
      <PageHeader
        title="Banking Settings"
        description={`The bank account printed on invoices. A change is proposed by one administrator and approved by another, both verified with a second factor, and takes effect ${settings.delay_hours === 0 ? "on approval" : `${settings.delay_hours} hours after approval`}. Issued invoices keep the details they were issued with.`}
      />
      <Alert>
        <ShieldAlertIcon />
        <AlertTitle>Bank details never change because of an email</AlertTitle>
        <AlertDescription>
          Payment-redirection fraud starts with a convincing message. Confirm any change by phone with a known contact before proposing it,
          and check every digit before approving.
        </AlertDescription>
      </Alert>
      <Card>
        <CardHeader>
          <CardTitle>Second factor</CardTitle>
        </CardHeader>
        <CardContent>
          <MfaPanel sessionAal={settings.session_aal} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Active details</CardTitle>
          {active ? (
            <CardDescription>
              Version {active.version}, active since <DateTime value={active.activated_at} />. Proposed by {who(active.proposed_by)}, approved
              by {who(active.decided_by)}.
            </CardDescription>
          ) : null}
        </CardHeader>
        <CardContent>
          {active ? <Details v={active} /> : <p className="text-sm text-foreground-light">No bank details are active. Invoices cannot be issued until a change is approved.</p>}
        </CardContent>
      </Card>
      {waiting.map((v) => (
        <Card key={v.id}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Version {v.version} <StatusBadge tone={toneForStatus(v.status)}>{humanise(v.status)}</StatusBadge>
            </CardTitle>
            <CardDescription>
              Proposed by {who(v.proposed_by)} <DateTime value={v.proposed_at} />: {v.reason}
              {v.status === "approved" ? (
                <>
                  {" "}
                  Approved by {who(v.decided_by)}; takes effect <DateTime value={v.effective_at} />.
                </>
              ) : null}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Details v={v} />
            <BankingDecisionButtons
              id={v.id}
              canApprove={v.status === "proposed" && v.proposed_by !== session.userId && verified}
              canCancel
            />
            {v.status === "proposed" && v.proposed_by === session.userId ? (
              <p className="text-xs text-foreground-lighter">You proposed this change; another administrator must approve it.</p>
            ) : null}
            {v.status === "proposed" && v.proposed_by !== session.userId && !verified ? (
              <p className="text-xs text-foreground-lighter">Verify your second factor above to approve or reject.</p>
            ) : null}
          </CardContent>
        </Card>
      ))}
      <Card>
        <CardHeader>
          <CardTitle>Propose a change</CardTitle>
          <CardDescription>
            {waiting.some((v) => v.status === "proposed")
              ? "A change is already waiting for approval. Cancel it to propose a different one."
              : verified
                ? "Enter the complete new details. The current details stay active until the change is approved and takes effect."
                : "Verify your second factor above to propose a change."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <BankingProposalForm
            disabled={!verified || waiting.some((v) => v.status === "proposed")}
            defaults={{
              bankName: base?.bank_name ?? "",
              accountName: base?.account_name ?? "",
              businessName: base?.business_name ?? "",
              abn: base?.abn ?? "",
              businessAddress: base?.business_address ?? "",
              paymentInstructions: base?.payment_instructions ?? "",
              paymentTermsDays: base?.default_payment_terms_days ?? 14,
            }}
          />
        </CardContent>
      </Card>
      {history.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>History</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Version</TableHead>
                  <TableHead>Account</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Proposed</TableHead>
                  <TableHead>Decided</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((v) => (
                  <TableRow key={v.id}>
                    <TableCell>{v.version}</TableCell>
                    <TableCell className="text-xs">
                      {v.bank_name} <span className="font-mono">{mask(v.account_number)}</span>
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(v.status)}>{humanise(v.status)}</StatusBadge>
                      {v.decision_note ? <div className="text-xs text-foreground-lighter">{v.decision_note}</div> : null}
                    </TableCell>
                    <TableCell className="text-xs">
                      {who(v.proposed_by)} · <DateTime value={v.proposed_at} />
                    </TableCell>
                    <TableCell className="text-xs">
                      {v.decided_by ? (
                        <>
                          {who(v.decided_by)} · <DateTime value={v.decided_at} />
                        </>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
