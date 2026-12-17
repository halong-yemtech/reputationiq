"use client";

import { ShoppingCartIcon } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useDebouncedCallback } from "@/hooks/use-debounced-callback";
import { useOrganisationEvents } from "@/hooks/use-organisation-events";
import { cn } from "@/lib/utils";
import { getOrderSignal, type OrderSignal } from "@/server/actions/orders";

/** How often the count is re-read when no live event arrives (the fallback if realtime drops). */
const POLL_MS = 60_000;
/** Pages whose lists show orders: they refresh when an order arrives or changes. */
const ORDER_PAGES = ["/cases", "/today", "/authorizations", "/businesses", "/call-list", "/analytics"];

const NewOrdersContext = createContext(0);

/** Orders waiting for their reviews to be checked; drives the red count in the navigation. */
export function useNewOrders(): number {
  return useContext(NewOrdersContext);
}

/**
 * The live signal for website orders. When the website takes an order, the database publishes
 * `order.received` on the organisation's private realtime topic; this shows a toast with the
 * order and its business, refreshes pages that list orders, and keeps the count of orders waiting
 * to be checked current (`order.status_changed` lowers it as staff accept or decline). Polling
 * every minute, and on returning to the tab, keeps the count right if the live connection drops.
 * Members who may not see orders get no signal.
 */
export function OrderSignalsProvider({
  organisationId,
  enabled,
  initialCount,
  children,
}: {
  organisationId: string;
  enabled: boolean;
  initialCount: number;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [count, setCount] = useState(initialCount);
  const [serverCount, setServerCount] = useState(initialCount);
  const seen = useRef(new Set<string>());
  const known = useRef(initialCount);

  // A server render (navigation, refresh) brings the latest count.
  if (initialCount !== serverCount) {
    setServerCount(initialCount);
    setCount(initialCount);
  }
  useEffect(() => {
    known.current = count;
  }, [count]);

  const refreshLists = useDebouncedCallback(() => {
    if (ORDER_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) router.refresh();
  }, 750);

  const announce = useCallback(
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

  const reread = useCallback(
    async (orderId?: string) => {
      const result = await getOrderSignal(orderId);
      if (!result.ok) return;
      const { newOrders, order } = result.data;
      // Without a live event (polling after a dropped connection), more waiting orders still get a toast.
      if (!orderId && newOrders > known.current) {
        toast(`${newOrders - known.current} new order${newOrders - known.current === 1 ? "" : "s"}`, {
          id: "orders:new",
          description: "Orders from the website are waiting to be checked.",
          icon: <ShoppingCartIcon className="size-4 text-brand-link" />,
          duration: 12_000,
          action: { label: "Open", onClick: () => router.push("/cases") },
        });
      }
      known.current = newOrders;
      setCount(newOrders);
      if (order) announce(order);
    },
    [announce, router],
  );

  useOrganisationEvents(organisationId, (event) => {
    if (!enabled || event.entity_type !== "review_order") return;
    if (seen.current.has(event.id)) return;
    seen.current.add(event.id);
    if (event.event_type === "order.received") {
      void reread(event.entity_id);
      refreshLists();
    } else if (event.event_type === "order.status_changed") {
      void reread();
      refreshLists();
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

  return <NewOrdersContext value={enabled ? count : 0}>{children}</NewOrdersContext>;
}

/** The red count beside a navigation entry; nothing when zero. */
export function NewOrdersBadge({ className, compact = false }: { className?: string; compact?: boolean }) {
  const count = useNewOrders();
  if (count <= 0) return null;
  const label = `${count} new order${count === 1 ? "" : "s"} to check`;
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
