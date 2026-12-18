import { CircleCheckIcon, CircleDashedIcon, CircleHelpIcon, CircleXIcon, ExternalLinkIcon, MailCheckIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import { CopyButton } from "@/components/orders/order-workflow";
import { GoogleInboundAddressForm } from "@/components/outreach/admin-forms";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { GoogleEmails, GoogleEmailSettings } from "@/lib/data/google-emails";
import { GMAIL_FILTER_QUERY } from "@/lib/google/report-email";
import { cn } from "@/lib/utils";

/*
 * Settings › Email › Google report emails (owner decisions of 2026-12-17): the
 * MailerSend inbound route's address, Gmail's forwarding confirmation, the
 * filter to paste into Gmail, what has arrived, and a checklist for when
 * nothing does. Only booleans about server secrets reach the page.
 */

export interface GoogleEmailSetupChecks {
  /** The CRM's public base URL (APP_BASE_URL), if set; not a secret. */
  baseUrl: string | null;
  /** MAILERSEND_INBOUND_SECRET is set (16+ characters). */
  inboundSecretSet: boolean;
  /** When the worker last started a run, if this member may see it. */
  workerLastRunAt: string | null | undefined;
}

const isPublicUrl = (url: string | null) => {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return !/^(localhost|127\.|0\.0\.0\.0|\[?::1\]?$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) && !host.endsWith(".local");
  } catch {
    return false;
  }
};

/** True when the worker started a run in the last 15 minutes (the page is rendered per request). */
function ranRecently(at: string | null): boolean {
  return at !== null && Date.now() - new Date(at).getTime() < 15 * 60_000;
}

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: ReactNode }) {
  return (
    <li className="relative flex gap-3">
      <span
        aria-hidden
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold tabular-nums",
          done ? "border-success bg-success/15 text-success" : "border-border-strong bg-card text-foreground-light",
        )}
      >
        {done ? <CircleCheckIcon className="size-3.5" /> : n}
      </span>
      <div className="min-w-0 flex-1 space-y-2 pb-1">
        <p className="text-sm font-medium text-foreground">
          {title}
          <span className="sr-only">{done ? " (done)" : ""}</span>
        </p>
        <div className="space-y-2 text-[13px] leading-relaxed text-foreground-light">{children}</div>
      </div>
    </li>
  );
}

function Check({ state, label, detail }: { state: "ok" | "bad" | "unknown" | "manual"; label: string; detail: ReactNode }) {
  const icons: Record<typeof state, { icon: LucideIcon; className: string; text: string }> = {
    ok: { icon: CircleCheckIcon, className: "text-success", text: "OK" },
    bad: { icon: CircleXIcon, className: "text-destructive", text: "Needs attention" },
    unknown: { icon: CircleHelpIcon, className: "text-foreground-lighter", text: "Unknown" },
    manual: { icon: CircleDashedIcon, className: "text-foreground-lighter", text: "Check by hand" },
  };
  const { icon: Icon, className, text } = icons[state];
  return (
    <li className="flex gap-2.5 py-2 first:pt-0 last:pb-0">
      <Icon className={cn("mt-0.5 size-4 shrink-0", className)} aria-hidden />
      <div className="min-w-0 text-[13px]">
        <p className="text-foreground">
          {label}
          <span className="sr-only"> ({text})</span>
        </p>
        <div className="text-xs leading-relaxed text-foreground-lighter">{detail}</div>
      </div>
    </li>
  );
}

function Figure({ label, value, tone }: { label: string; value: ReactNode; tone?: Tone }) {
  return (
    <div className="min-w-0 rounded-lg border bg-card px-3 py-2">
      <p className="truncate text-xs text-foreground-lighter">{label}</p>
      <p className={cn("mt-0.5 truncate text-lg font-semibold tabular-nums", tone === "warning" ? "text-warning" : "text-heading")}>{value}</p>
    </div>
  );
}

export function GoogleEmailSetupCard({
  organisationId,
  available,
  settings,
  emails,
  checks,
}: {
  organisationId: string;
  /** False before the Google report emails migration is applied. */
  available: boolean;
  settings: GoogleEmailSettings | null;
  /** Counts and the last email (null when this member cannot read orders). */
  emails: GoogleEmails | null;
  checks: GoogleEmailSetupChecks;
}) {
  const address = settings?.inbound_address ?? null;
  const confirmation = settings?.forwarding_received_at ? settings : null;
  const webhookUrl = checks.baseUrl ? `${checks.baseUrl.replace(/\/+$/, "")}/api/webhooks/email/mailersend` : null;
  const publicUrl = isPublicUrl(checks.baseUrl);
  const workerRecent = checks.workerLastRunAt === undefined ? undefined : ranRecently(checks.workerLastRunAt);
  const received = emails?.counts.total ?? 0;

  return (
    <div id="google-report-emails" className="scroll-mt-4">
      <SectionCard
        title="Google report emails"
        icon={MailCheckIcon}
        description="Gmail forwards Google's emails about the reviews you reported to a MailerSend inbound route; the CRM reads each one and suggests what Google decided. Staff confirm it under Orders › Google emails. Owner or admin."
        actions={
          <Button asChild size="sm" variant="outline">
            <Link href="/cases/google-emails">Open Google emails</Link>
          </Button>
        }
      >
        {!available ? (
          <Alert>
            <CircleHelpIcon className="text-warning" />
            <AlertTitle>Needs the database update</AlertTitle>
            <AlertDescription>
              Apply the Google report emails migration (20261218000100) to set this up. Nothing else is affected until then.
            </AlertDescription>
          </Alert>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="space-y-5">
              <div className="flex flex-wrap gap-2">
                <StatusBadge tone={address ? "ok" : "warning"}>{address ? "Inbound address set" : "No inbound address yet"}</StatusBadge>
                <StatusBadge tone={confirmation ? "ok" : "neutral"}>
                  {confirmation ? "Gmail's confirmation received" : "No Gmail confirmation yet"}
                </StatusBadge>
                <StatusBadge tone={received > 0 ? "ok" : "neutral"}>{received > 0 ? "Google emails arriving" : "No Google email yet"}</StatusBadge>
              </div>

              <ol className="space-y-5">
                <Step n={1} title="Create the MailerSend inbound route" done={Boolean(address)}>
                  <p>
                    In MailerSend, add an inbound route that forwards to the CRM&apos;s webhook, and put the route&apos;s signing secret in the
                    server setting MAILERSEND_INBOUND_SECRET. Then paste the route&apos;s address here.
                  </p>
                  {webhookUrl ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="rounded-md border bg-surface-100 px-2 py-1 font-mono text-xs break-all text-foreground">{webhookUrl}</code>
                      <CopyButton value={webhookUrl} label="Copy webhook URL" />
                    </div>
                  ) : (
                    <p className="text-xs text-warning">APP_BASE_URL is not set, so the webhook address cannot be shown.</p>
                  )}
                  <GoogleInboundAddressForm organisationId={organisationId} address={address} />
                </Step>

                <Step n={2} title="Add it as a forwarding address in Gmail" done={Boolean(confirmation)}>
                  <p>
                    In the Gmail account you report reviews with: Settings › See all settings › Forwarding and POP/IMAP › Add a forwarding address,
                    and enter the inbound address. Gmail emails a confirmation to it; its code and link appear here within a minute or two.
                  </p>
                  {confirmation ? (
                    <div className="space-y-3 rounded-lg border border-success/40 bg-success/5 p-3">
                      <div className="flex flex-wrap items-center gap-3">
                        {confirmation.forwarding_code ? (
                          <>
                            <span className="font-mono text-xl font-semibold tracking-wider text-heading">{confirmation.forwarding_code}</span>
                            <CopyButton value={confirmation.forwarding_code} label="Copy code" />
                          </>
                        ) : (
                          <span className="text-sm text-foreground-light">The code could not be read from Gmail&apos;s email.</span>
                        )}
                        {confirmation.forwarding_link ? (
                          <Button asChild size="sm">
                            <a href={confirmation.forwarding_link} target="_blank" rel="noopener noreferrer">
                              <ExternalLinkIcon /> Open Gmail&apos;s confirmation link
                            </a>
                          </Button>
                        ) : null}
                      </div>
                      <p className="text-xs text-foreground-lighter">
                        {confirmation.forwarding_requested_by ? `Requested by ${confirmation.forwarding_requested_by} · ` : ""}
                        received <DateTime value={confirmation.forwarding_received_at} />. Enter the code in Gmail, or open the link while signed in
                        to that Gmail account.
                      </p>
                    </div>
                  ) : (
                    <p className="rounded-md border border-dashed px-3 py-2 text-xs text-foreground-lighter">
                      {address ? "Waiting for Gmail's confirmation email." : "Save the inbound address first, so Gmail's confirmation reaches the CRM."}
                    </p>
                  )}
                </Step>

                <Step n={3} title="Create a Gmail filter that forwards Google's emails" done={received > 0}>
                  <p>
                    In Gmail&apos;s search box, open Show search options, paste this into &ldquo;Has the words&rdquo; (or the search box), then
                    Create filter › Forward it to: the inbound address.
                  </p>
                  <div className="space-y-2">
                    <pre className="rounded-md border bg-surface-100 px-3 py-2 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground">
                      {GMAIL_FILTER_QUERY}
                    </pre>
                    <CopyButton value={GMAIL_FILTER_QUERY} label="Copy filter" />
                  </div>
                  <p className="text-xs text-foreground-lighter">
                    It catches Google&apos;s emails that mention a review together with a report, request, removal, policy or case, and skips
                    &ldquo;new review&rdquo; notifications. Widen or narrow it if Google writes from other addresses or in other words.
                  </p>
                </Step>
              </ol>
            </div>

            <div className="space-y-5">
              {emails ? (
                <div className="space-y-2">
                  <p className="text-xs font-medium tracking-wide text-foreground-lighter uppercase">Received</p>
                  <div className="grid grid-cols-2 gap-2">
                    <Figure label="Last Google email" value={emails.last_received_at ? <DateTime value={emails.last_received_at} /> : "None yet"} />
                    <Figure label="To confirm" value={emails.counts.pending.toLocaleString("en-AU")} tone={emails.counts.pending ? "warning" : undefined} />
                    <Figure label="For information" value={emails.counts.info.toLocaleString("en-AU")} />
                    <Figure label="Confirmed" value={emails.counts.confirmed.toLocaleString("en-AU")} />
                    <Figure label="Dismissed" value={emails.counts.dismissed.toLocaleString("en-AU")} />
                    <Figure label="Need matching" value={emails.counts.unmatched.toLocaleString("en-AU")} tone={emails.counts.unmatched ? "warning" : undefined} />
                  </div>
                </div>
              ) : null}

              <div className="space-y-2">
                <p className="text-xs font-medium tracking-wide text-foreground-lighter uppercase">Not receiving?</p>
                <ul className="divide-y rounded-lg border bg-card px-3 py-2">
                  <Check
                    state="manual"
                    label="The MailerSend inbound route forwards to the CRM"
                    detail={webhookUrl ? <span className="break-all">Its webhook must be {webhookUrl}</span> : "Its webhook must be the CRM's /api/webhooks/email/mailersend."}
                  />
                  <Check
                    state={checks.inboundSecretSet ? "ok" : "bad"}
                    label="MAILERSEND_INBOUND_SECRET is set"
                    detail={checks.inboundSecretSet ? "Inbound posts are verified with it." : "Without it the CRM refuses every inbound email (401)."}
                  />
                  <Check
                    state={publicUrl ? "ok" : "bad"}
                    label="The CRM is on a public URL"
                    detail={
                      publicUrl
                        ? `MailerSend can reach ${checks.baseUrl}.`
                        : "APP_BASE_URL is missing or local, so MailerSend cannot reach this CRM. Deploy it or use a tunnel."
                    }
                  />
                  <Check
                    state={workerRecent === undefined ? "unknown" : workerRecent ? "ok" : "bad"}
                    label="The worker is running"
                    detail={
                      workerRecent === undefined
                        ? "Seeing the worker needs the automation.read permission."
                        : workerRecent
                          ? "Emails are read within seconds of arriving."
                          : "No worker run in the last 15 minutes: emails are stored but not read. See Settings › Automation › System health."
                    }
                  />
                  <Check
                    state={confirmation ? "ok" : "bad"}
                    label="Gmail forwarding is confirmed"
                    detail={confirmation ? "Gmail's confirmation reached the CRM." : "Add the forwarding address in Gmail and confirm it (step 2)."}
                  />
                  <Check state="manual" label="The Gmail filter forwards Google's emails" detail="Search Gmail with the filter: Google's report emails should be listed." />
                </ul>
              </div>
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
