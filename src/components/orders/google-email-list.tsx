import { MailIcon, TriangleAlertIcon } from "lucide-react";
import { DateTime } from "@/components/common/date-time";
import { GoogleEmailActions, type GoogleEmailPermissions } from "@/components/orders/google-email-actions";
import { GoogleEmailStatusBadge, GoogleKindBadge } from "@/components/orders/google-email-status";
import type { GoogleEmailRow, GoogleOpenReport, GoogleReportedItem } from "@/lib/data/google-emails";
import { cn } from "@/lib/utils";

/**
 * Google's emails about one report (or one order), compact, for the customer
 * file's "Reports to Google": what Google says, when, where the email stands,
 * and the same Confirm as the Google emails tab.
 */
export function GoogleEmailList({
  emails,
  items,
  reports,
  can,
  className,
}: {
  emails: readonly GoogleEmailRow[];
  items: readonly GoogleReportedItem[];
  reports?: readonly GoogleOpenReport[];
  can: GoogleEmailPermissions;
  className?: string;
}) {
  if (emails.length === 0) return null;
  return (
    <ul className={cn("space-y-1.5", className)} aria-label="Google's emails">
      {emails.map((e) => {
        const open = e.status === "pending" || e.status === "info";
        return (
          <li
            key={e.id}
            className={cn(
              "flex flex-col gap-2 rounded-lg border px-3 py-2 sm:flex-row sm:items-center sm:justify-between",
              e.status === "pending" ? "border-warning/40 bg-warning/5" : "bg-surface-100",
            )}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <MailIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                <GoogleKindBadge kind={e.kind} prefix />
                {!open ? <GoogleEmailStatusBadge status={e.status} /> : null}
                {!e.google_sender ? (
                  <span className="inline-flex items-center gap-1 text-xs text-warning">
                    <TriangleAlertIcon className="size-3" aria-hidden /> Not from a Google address
                  </span>
                ) : null}
              </div>
              <div className="truncate text-xs text-foreground-lighter">
                <DateTime value={e.received_at} />
                {e.subject ? <> · {e.subject}</> : null}
                {e.references.length > 0 ? <span className="font-mono"> · {e.references.join(", ")}</span> : null}
              </div>
              {e.status === "confirmed" ? (
                <div className="text-xs text-foreground-light">
                  Confirmed: {e.confirmed_outcome === "removed" ? "removed" : "stays online"} for {e.confirmed_item_ids.length} review
                  {e.confirmed_item_ids.length === 1 ? "" : "s"}
                </div>
              ) : null}
            </div>
            <GoogleEmailActions email={e} items={items} reports={reports} can={can} />
          </li>
        );
      })}
    </ul>
  );
}
