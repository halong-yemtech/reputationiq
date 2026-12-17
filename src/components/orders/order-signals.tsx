"use client";

import { MailCheckIcon, MailQuestionIcon, MailWarningIcon, ShoppingCartIcon } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useDebouncedCallback } from "@/hooks/use-debounced-callback";
import { useOrganisationEvents } from "@/hooks/use-organisation-events";
import { GOOGLE_EMAIL_KIND_LABELS } from "@/lib/google/report-email";
import { cn } from "@/lib/utils";
import { getGoogleEmailSignal, type GoogleEmailSignal } from "@/server/actions/google-emails";
import { getOrderSignal, type OrderSignal } from "@/server/actions/orders";

/** How often the counts are re-read when no live event arrives (the fallback if realtime drops). */
const POLL_MS = 60_000;
/** Pages whose lists show orders: they refresh when an order arrives or changes. */
const ORDER_PAGES = ["/cases", "/today", "/businesses", "/call-list", "/analytics"];
/** Pages that show Google's emails (the Google emails tab is under /cases; Settings › Email shows the setup). */
const GOOGLE_PAGES = ["/cases", "/businesses", "/admin/email"];
/** The Google emails tab. */
export const GOOGLE_EMAILS_HREF = "/cases/google-emails";

interface SignalCounts {
  /** Website orders waiting for their reviews to be checked. */
  newOrders: number;
  /** Google emails waiting for a person to confirm Google's decision. */
  googleEmails: number;
}

const SignalsContext = createContext<SignalCounts>({ newOrders: 0, googleEmails: 0 });

/** Orders waiting for their reviews to be checked; drives the red count in the navigation. */
export function useNewOrders(): number {
  return useContext(SignalsContext).newOrders;
}

/** Google emails waiting to be confirmed; drives the red count on the Google emails tab. */
export function useGoogleEmails(): number {
  return useContext(SignalsContext).googleEmails;
}

const onPage = (pathname: string, pages: readonly string[]) => pages.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** The toast for one Google email, by what Google says and whether it is matched to an order. */
function googleToastCopy(email: NonNullable<GoogleEmailSignal["email"]>): { title: string; description: string; icon: ReactNode } {
  const order = email.order;
  const test = email.isTest ? " · test" : "";
  const icon = (Icon: typeof MailCheckIcon, tone: string) => <Icon className={cn("size-4", tone)} />;
  if (!order) {
    return {
      title: "Google email received — needs matching",
      description: `Google says: ${GOOGLE_EMAIL_KIND_LABELS[email.kind].toLowerCase()}. Assign it to a report${test}.`,
      icon: icon(MailQuestionIcon, "text-warning"),
    };
  }
  const where = `${order.label}${order.businessName ? ` · ${order.businessName}` : ""}`;
  switch (email.kind) {
    case "removed":
      return { title: `Google: review removed — ${order.label}`, description: `${where} · confirm${test}`, icon: icon(MailCheckIcon, "text-success") };
    case "not_removed":
      return { title: `Google: review kept — ${order.label}`, description: `${where} · confirm${test}`, icon: icon(MailCheckIcon, "text-brand-link") };
    case "needs_info":
      return { title: `Google needs more information — ${order.label}`, description: `${where}${test}`, icon: icon(MailWarningIcon, "text-warning") };
    case "received":
      return { title: `Google received the report — ${order.label}`, description: `${where}${test}`, icon: icon(MailCheckIcon, "text-brand-link") };
    case "in_review":
      return { title: `Google is reviewing the report — ${order.label}`, description: `${where}${test}`, icon: icon(MailCheckIcon, "text-brand-link") };
    case "unknown":
      return { title: `Google email — ${order.label}`, description: `${where} · read it and confirm${test}`, icon: icon(MailQuestionIcon, "text-warning") };
  }
}

/**
 * The live signals for website orders and Google's emails. When the website takes an order, the
 * database publishes `order.received` on the organisation's private realtime topic; when one of
 * Google's emails about a review report arrives, `google_email.received`. Each shows a toast,
 * refreshes the pages that list them, and keeps the red counts current (orders waiting to be
 * checked; Google emails waiting to be confirmed). Polling every minute, and on returning to the
 * tab, keeps the counts right if the live connection drops. Members who may not see orders get no
 * signal; Gmail's forwarding confirmation is announced only to members who manage email settings.
 */
export function OrderSignalsProvider({
  organisationId,
  enabled,
  initialCount,
  initialGoogleCount = 0,
  settingsEnabled = false,
  children,
}: {
  organisationId: string;
  enabled: boolean;
  initialCount: number;
  initialGoogleCount?: number;
  settingsEnabled?: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [counts, setCounts] = useState<SignalCounts>({ newOrders: initialCount, googleEmails: initialGoogleCount });
  const [serverCounts, setServerCounts] = useState<SignalCounts>({ newOrders: initialCount, googleEmails: initialGoogleCount });
  const seen = useRef(new Set<string>());
  const known = useRef<SignalCounts>(counts);

  // A server render (navigation, refresh) brings the latest counts.
  if (initialCount !== serverCounts.newOrders || initialGoogleCount !== serverCounts.googleEmails) {
    setServerCounts({ newOrders: initialCount, googleEmails: initialGoogleCount });
    setCounts({ newOrders: initialCount, googleEmails: initialGoogleCount });
  }
  useEffect(() => {
    known.current = counts;
  }, [counts]);

  const refreshOrderPages = useDebouncedCallback(() => {
    if (onPage(pathname, ORDER_PAGES)) router.refresh();
  }, 750);
  const refreshGooglePages = useDebouncedCallback(() => {
    if (onPage(pathname, GOOGLE_PAGES)) router.refresh();
  }, 750);

  const announceOrder = useCallback(
    (order: OrderSignal["order"]) => {
      if (!order) return;
      const href = `/businesses/${order.businessId}?order=${order.id}`;
      toast(`New order ${order.label}`, {
        id: `order:${order.id}`,
        description: [order.businessName, `${order.reviews} review${order.reviews === 1 ? "" : "s"} to check`, order.isTest ? "test order" : null]
          .filter(Boolean)
          .join(" · "),
        icon: <ShoppingCartIcon className="size-4 text-brand-link" />,
        duration: 12_000,
        action: { label: "Open", onClick: () => router.push(href) },
      });
    },
    [router],
  );

  const announceGoogle = useCallback(
    (email: GoogleEmailSignal["email"]) => {
      if (!email) return;
      const copy = googleToastCopy(email);
      toast(copy.title, {
        id: `google-email:${email.id}`,
        description: copy.description,
        icon: copy.icon,
        duration: 15_000,
        action: { label: "Open", onClick: () => router.push(GOOGLE_EMAILS_HREF) },
      });
    },
    [router],
  );

  const reread = useCallback(
    async (orderId?: string) => {
      const result = await getOrderSignal(orderId);
      if (!result.ok) return;
      const { newOrders, googleEmails, order } = result.data;
      // Without a live event (polling after a dropped connection), more waiting items still get a toast.
      if (!orderId && newOrders > known.current.newOrders) {
        const more = newOrders - known.current.newOrders;
        toast(`${more} new order${more === 1 ? "" : "s"}`, {
          id: "orders:new",
          description: "Orders from the website are waiting to be checked.",
          icon: <ShoppingCartIcon className="size-4 text-brand-link" />,
          duration: 12_000,
          action: { label: "Open", onClick: () => router.push("/cases") },
        });
      }
      if (!orderId && googleEmails > known.current.googleEmails) {
        const more = googleEmails - known.current.googleEmails;
        toast(`${more} Google email${more === 1 ? "" : "s"} to confirm`, {
          id: "google-emails:new",
          description: "Google wrote about reviews you reported. Confirm what it decided.",
          icon: <MailCheckIcon className="size-4 text-brand-link" />,
          duration: 12_000,
          action: { label: "Open", onClick: () => router.push(GOOGLE_EMAILS_HREF) },
        });
      }
      known.current = { newOrders, googleEmails };
      setCounts({ newOrders, googleEmails });
      if (order) announceOrder(order);
    },
    [announceOrder, router],
  );

  const rereadGoogle = useCallback(
    async (emailId?: string) => {
      const result = await getGoogleEmailSignal(emailId);
      if (!result.ok) return;
      const { pending, email } = result.data;
      known.current = { ...known.current, googleEmails: pending };
      setCounts((c) => ({ ...c, googleEmails: pending }));
      if (email) announceGoogle(email);
    },
    [announceGoogle],
  );

  useOrganisationEvents(organisationId, (event) => {
    if (!enabled || seen.current.has(event.id)) return;
    if (event.entity_type === "review_order") {
      seen.current.add(event.id);
      if (event.event_type === "order.received") {
        void reread(event.entity_id);
        refreshOrderPages();
      } else if (event.event_type === "order.status_changed") {
        void reread();
        refreshOrderPages();
      }
    } else if (event.entity_type === "google_report_email") {
      seen.current.add(event.id);
      if (event.event_type === "google_email.received") {
        void rereadGoogle(event.entity_id);
        refreshGooglePages();
      } else if (event.event_type === "google_email.changed") {
        void rereadGoogle();
        refreshGooglePages();
      }
    } else if (event.event_type === "google_email.forwarding_confirmation" || event.event_type === "google_email.settings_changed") {
      seen.current.add(event.id);
      if (event.event_type === "google_email.forwarding_confirmation" && settingsEnabled) {
        toast("Gmail's forwarding confirmation arrived", {
          id: `gmail-forwarding:${event.id}`,
          description: "Its code and link are in Settings › Email, under Google report emails.",
          icon: <MailCheckIcon className="size-4 text-brand-link" />,
          duration: 15_000,
          action: { label: "Open", onClick: () => router.push("/admin/email") },
        });
      }
      if (onPage(pathname, ["/admin/email"])) router.refresh();
    }
  });

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => void reread(), POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void reread();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, reread]);

  return <SignalsContext value={enabled ? counts : { newOrders: 0, googleEmails: 0 }}>{children}</SignalsContext>;
}

/**
 * What a navigation count shows: `new_orders` (orders to check), `google_emails` (Google emails to
 * confirm), or `orders` (both, for the Orders section in the sidebar).
 */
export type NavBadgeKind = "orders" | "new_orders" | "google_emails";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The red count beside a navigation entry; nothing when zero. */
export function NavCountBadge({ kind, className, compact = false }: { kind: NavBadgeKind; className?: string; compact?: boolean }) {
  const { newOrders, googleEmails } = useContext(SignalsContext);
  const count = kind === "orders" ? newOrders + googleEmails : kind === "new_orders" ? newOrders : googleEmails;
  if (count <= 0) return null;
  const parts = [
    kind !== "google_emails" && newOrders > 0 ? plural(newOrders, "new order", "new orders") + " to check" : null,
    kind !== "new_orders" && googleEmails > 0 ? plural(googleEmails, "Google email", "Google emails") + " to confirm" : null,
  ].filter(Boolean);
  const label = parts.join(", ");
  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className={cn(
        // A notification red that reads with white numerals on the navy sidebar and on white (4.8:1).
        "inline-flex shrink-0 items-center justify-center rounded-full bg-[#dc2626] font-semibold text-white tabular-nums",
        compact ? "h-4 min-w-4 px-1 text-[10px] leading-none" : "h-5 min-w-5 px-1.5 text-[11px] leading-none",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** The red count of new orders (kept for existing callers). */
export function NewOrdersBadge(props: { className?: string; compact?: boolean }) {
  return <NavCountBadge kind="new_orders" {...props} />;
}
