import {
  BuildingIcon,
  CalendarClockIcon,
  FileClockIcon,
  FilePenLineIcon,
  HashIcon,
  HistoryIcon,
  KeyRoundIcon,
  LandmarkIcon,
  MapPinIcon,
  ReceiptTextIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldQuestionIcon,
  TimerIcon,
  UserIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { DetailGrid, DetailItem, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { BankingDecisionButtons, BankingProposalForm, MfaPanel } from "@/components/finance/banking";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
    <DetailGrid>
      <DetailItem label="Bank" icon={LandmarkIcon}>
        {v.bank_name}
      </DetailItem>
      <DetailItem label="Account name" icon={UserIcon}>
        {v.account_name}
      </DetailItem>
      <DetailItem label="BSB and account" icon={HashIcon}>
        <span className="font-mono">
          {full ? formatBsb(v.bsb) : mask(v.bsb)} · {full ? v.account_number : mask(v.account_number)}
        </span>
      </DetailItem>
      <DetailItem label="Business" icon={BuildingIcon}>
        {v.business_name}
      </DetailItem>
      <DetailItem label="ABN" icon={ReceiptTextIcon}>
        <span className="tabular-nums">{formatAbn(v.abn)}</span>
      </DetailItem>
      <DetailItem label="Payment terms" icon={CalendarClockIcon}>
        {v.default_payment_terms_days} days
      </DetailItem>
      {v.business_address ? (
        <DetailItem label="Address" icon={MapPinIcon} className="sm:col-span-2 lg:col-span-3">
          {v.business_address}
        </DetailItem>
      ) : null}
      {v.payment_instructions ? (
        <DetailItem label="Payment instructions" icon={ReceiptTextIcon} className="sm:col-span-2 lg:col-span-3">
          {v.payment_instructions}
        </DetailItem>
      ) : null}
    </DetailGrid>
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
  const historyStatuses = [...new Set(history.map((v) => v.status))].sort();

  const historyRows: DataRow[] = history.map((v) => ({
    id: v.id,
    search: `${v.version} ${v.bank_name} ${v.account_name} ${v.business_name} ${humanise(v.status)} ${who(v.proposed_by)} ${v.decided_by ? who(v.decided_by) : ""} ${v.decision_note ?? ""}`,
    facets: { status: v.status },
    sort: { version: v.version, account: v.bank_name, status: v.status, proposed: v.proposed_at, decided: v.decided_at },
    export: { account: `${v.bank_name} ${mask(v.account_number)}`, status: humanise(v.status) },
    cells: {
      version: <span className="font-medium tabular-nums">v{v.version}</span>,
      account: (
        <span className="text-xs">
          {v.bank_name} <span className="font-mono">{mask(v.account_number)}</span>
        </span>
      ),
      status: (
        <div className="max-w-64 space-y-1 whitespace-normal">
          <StatusBadge tone={toneForStatus(v.status)}>{humanise(v.status)}</StatusBadge>
          {v.decision_note ? <div className="text-xs text-foreground-lighter">{v.decision_note}</div> : null}
        </div>
      ),
      proposed: (
        <span className="text-xs">
          {who(v.proposed_by)} · <DateTime value={v.proposed_at} />
        </span>
      ),
      decided: v.decided_by ? (
        <span className="text-xs">
          {who(v.decided_by)} · <DateTime value={v.decided_at} />
        </span>
      ) : (
        "—"
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Banking Settings"
        description={`The bank account printed on invoices. A change is proposed by one administrator and approved by another, both verified with a second factor, and takes effect ${settings.delay_hours === 0 ? "on approval" : `${settings.delay_hours} hours after approval`}. Issued invoices keep the details they were issued with.`}
      >
        <StatCardGrid>
          <StatCard
            label="Active details"
            value={active ? `Version ${active.version}` : "None"}
            icon={LandmarkIcon}
            tone={active ? "brand" : "critical"}
            hint={active ? active.bank_name : "Invoices cannot be issued"}
          />
          <StatCard
            label="Changes waiting"
            value={waiting.length.toLocaleString("en-AU")}
            icon={FileClockIcon}
            tone={waiting.length > 0 ? "warning" : "default"}
            hint={
              waiting.some((v) => v.status === "proposed")
                ? "A proposal needs a second administrator"
                : waiting.length > 0
                  ? "Approved, waiting to take effect"
                  : "Nothing to approve"
            }
          />
          <StatCard
            label="Your second factor"
            value={verified ? "Verified" : "Not verified"}
            icon={verified ? ShieldCheckIcon : ShieldQuestionIcon}
            tone={verified ? "brand" : "warning"}
            hint={verified ? "This session can propose and approve" : "Verify below to propose or approve"}
          />
          <StatCard
            label="Delay before a change applies"
            value={settings.delay_hours === 0 ? "None" : `${settings.delay_hours} h`}
            icon={TimerIcon}
            hint={settings.delay_hours === 0 ? "Takes effect on approval" : "Counted from approval"}
          />
        </StatCardGrid>
      </PageHeader>
      <Alert>
        <ShieldAlertIcon className="text-warning" />
        <AlertTitle>Bank details never change because of an email</AlertTitle>
        <AlertDescription>
          Payment-redirection fraud starts with a convincing message. Confirm any change by phone with a known contact before proposing it,
          and check every digit before approving.
        </AlertDescription>
      </Alert>


      <SectionCard title="Second factor" icon={KeyRoundIcon}>
        <MfaPanel sessionAal={settings.session_aal} />
      </SectionCard>

      <SectionCard
        title="Active details"
        icon={LandmarkIcon}
        description={
          active ? (
            <>
              Version {active.version}, active since <DateTime value={active.activated_at} />. Proposed by {who(active.proposed_by)}, approved by{" "}
              {who(active.decided_by)}.
            </>
          ) : undefined
        }
        actions={active ? <StatusBadge tone="ok">Active</StatusBadge> : <StatusBadge tone="critical">None active</StatusBadge>}
      >
        {active ? (
          <Details v={active} />
        ) : (
          <EmptyState
            icon={LandmarkIcon}
            title="No bank details are active"
            description="Invoices cannot be issued until a change is approved."
            className="py-8"
          />
        )}
      </SectionCard>

      {waiting.map((v) => (
        <SectionCard
          key={v.id}
          title={`Version ${v.version}`}
          icon={FileClockIcon}
          actions={<StatusBadge tone={toneForStatus(v.status)}>{humanise(v.status)}</StatusBadge>}
          description={
            <>
              Proposed by {who(v.proposed_by)} <DateTime value={v.proposed_at} />: {v.reason}
              {v.status === "approved" ? (
                <>
                  {" "}
                  Approved by {who(v.decided_by)}; takes effect <DateTime value={v.effective_at} />.
                </>
              ) : null}
            </>
          }
          contentClassName="space-y-4"
        >
          <Details v={v} />
          <div className="flex flex-wrap items-center gap-3 border-t pt-4">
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
          </div>
        </SectionCard>
      ))}

      <SectionCard
        title="Propose a change"
        icon={FilePenLineIcon}
        description={
          waiting.some((v) => v.status === "proposed")
            ? "A change is already waiting for approval. Cancel it to propose a different one."
            : verified
              ? "Enter the complete new details. The current details stay active until the change is approved and takes effect."
              : "Verify your second factor above to propose a change."
        }
      >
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
      </SectionCard>

      {history.length > 0 ? (
        <section className="space-y-3">
          <SectionHeading title="History" description="Superseded, rejected and cancelled versions. Account numbers are masked." />
          <DataTable
            noun="versions"
            searchPlaceholder="Bank, account name or note"
            columns={[
              { key: "version", header: "Version" },
              { key: "account", header: "Account" },
              { key: "status", header: "Status" },
              { key: "proposed", header: "Proposed", format: "date", hideBelow: "md" },
              { key: "decided", header: "Decided", format: "date", hideBelow: "md" },
            ]}
            facets={[{ key: "status", label: "Status", allLabel: "Any status", options: historyStatuses.map((s) => ({ value: s, label: humanise(s) })) }]}
            rows={historyRows}
            defaultSort={{ key: "version", dir: "desc" }}
            empty={<EmptyState icon={HistoryIcon} title="No earlier versions" />}
          />
        </section>
      ) : null}
    </>
  );
}
