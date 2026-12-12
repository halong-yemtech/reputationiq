import { BanIcon, ClockIcon, MegaphoneIcon, PaperclipIcon, SendIcon, UserRoundIcon } from "lucide-react";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import type { TimelineItem } from "@/lib/data/queries";
import { INBOUND_CATEGORY_LABELS, type InboundCategory } from "@/lib/email/variables";
import { cn } from "@/lib/utils";

/**
 * A conversation as a thread: the contact's messages on the left, ours on the
 * right. Inbound content is untrusted data: plain text only, never HTML, and
 * links are not fetched.
 */
export function ConversationThread({ timeline, names }: { timeline: readonly TimelineItem[]; names: Map<string, string> }) {
  return (
    <ol className="space-y-5">
      {timeline.map((t) =>
        t.direction === "inbound" ? (
          <li key={t.id} className="flex items-start gap-3 pr-6 sm:pr-16">
            <span
              aria-hidden
              className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full border bg-surface-100 text-foreground-light"
            >
              <UserRoundIcon className="size-4" />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <span className="font-medium text-foreground">{t.from_name ?? t.from_address}</span>
                <span className="text-xs text-foreground-lighter">
                  <DateTime value={t.at} />
                </span>
                {t.category ? (
                  <StatusBadge
                    tone={t.category === "potential_security_threat" ? "critical" : t.category === "unknown" ? "warning" : "neutral"}
                  >
                    {INBOUND_CATEGORY_LABELS[t.category as InboundCategory] ?? humanise(t.category)}
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="neutral">Processing</StatusBadge>
                )}
              </div>
              <div className="rounded-xl rounded-tl-sm border bg-card px-4 py-3 shadow-card">
                {t.subject ? <div className="mb-1.5 text-xs font-medium text-foreground-light">{t.subject}</div> : null}
                <p className="text-sm break-words whitespace-pre-line text-foreground">{t.text}</p>
              </div>
              {t.reasons?.[0] ? <p className="text-xs text-foreground-lighter">{t.reasons[0]}</p> : null}
              {t.attachments.length > 0 ? (
                <p className="flex items-center gap-1.5 text-xs text-foreground-lighter">
                  <PaperclipIcon className="size-3" aria-hidden />
                  {t.attachments.length} attachment(s) not stored: {t.attachments.map((a) => a.filename).join(", ")}
                </p>
              ) : null}
            </div>
          </li>
        ) : (
          <li key={t.id} className="flex items-start justify-end gap-3 pl-6 sm:pl-16">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-sm">
                <StatusBadge tone={toneForStatus(t.status === "bounced" || t.status === "complained" ? "failed" : t.status)}>
                  {humanise(t.status)}
                </StatusBadge>
                <span className="text-xs text-foreground-lighter">
                  <DateTime value={t.at} />
                </span>
                <span className="font-medium text-foreground">
                  {t.kind === "reply"
                    ? `Reply by ${t.created_by ? (names.get(t.created_by) ?? "staff") : "staff"}`
                    : `Campaign step ${t.step_number ?? ""}`}
                </span>
              </div>
              <div
                className={cn(
                  "rounded-xl rounded-tr-sm border bg-surface-100 px-4 py-3",
                  t.status === "blocked" && "border-destructive/40",
                )}
              >
                {t.subject ? <div className="mb-1.5 text-xs font-medium text-foreground-light">{t.subject}</div> : null}
                {t.text ? (
                  <p className="text-sm break-words whitespace-pre-line text-foreground">{t.text}</p>
                ) : (
                  <p className="flex items-center gap-1.5 text-xs text-foreground-lighter">
                    <ClockIcon className="size-3" aria-hidden />
                    <span>
                      Not sent yet (due <DateTime value={t.send_after} />
                      ). {t.waiting_reason ?? ""}
                    </span>
                  </p>
                )}
              </div>
              {t.block_reason ? (
                <p className="flex items-center justify-end gap-1.5 text-xs text-destructive">
                  <BanIcon className="size-3" aria-hidden />
                  Blocked: {humanise(t.block_reason)}
                </p>
              ) : null}
            </div>
            <span
              aria-hidden
              className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full border border-brand/30 bg-brand/10 text-brand-link"
            >
              {t.kind === "reply" ? <SendIcon className="size-3.5" /> : <MegaphoneIcon className="size-3.5" />}
            </span>
          </li>
        ),
      )}
    </ol>
  );
}
