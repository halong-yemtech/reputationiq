"use client";

import { ExternalLinkIcon, XIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, type MouseEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

/**
 * A record page shown in a drawer over the page it was opened from (an
 * intercepted route in the `@drawer` slot). The URL is the record's own, so it
 * can be shared; opening it directly or refreshing shows the full page.
 *
 * Links followed inside the drawer replace the current history entry, so
 * Close, Escape and the browser's Back all return to the page underneath,
 * however far someone has clicked through records in the drawer.
 */
export function RouteDrawer({ title, children }: { title: string; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [open, setOpen] = useState(true);
  const fullPage = search ? `${pathname}?${search}` : pathname;

  const close = () => {
    setOpen(false);
    router.back();
  };

  const onClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const anchor = (e.target as Element | null)?.closest?.("a");
    if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download") || anchor.dataset.fullPage !== undefined) return;
    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    e.preventDefault();
    router.replace(`${url.pathname}${url.search}${url.hash}`, { scroll: false });
  };

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="gap-0 overflow-hidden p-0 data-[side=right]:inset-y-2 data-[side=right]:right-2 data-[side=right]:h-auto data-[side=right]:w-[calc(100%-1rem)] data-[side=right]:rounded-xl data-[side=right]:border data-[side=right]:sm:max-w-[min(76rem,calc(100vw-2.5rem))]"
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4">
          <div className="min-w-0">
            <SheetTitle className="truncate text-[13px] font-medium text-foreground-light">{title}</SheetTitle>
            <SheetDescription className="sr-only">Details open in a drawer. Close it to return to the page underneath.</SheetDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="sm" asChild>
              {/* A plain link: a full page load, not another drawer. */}
              <a href={fullPage} data-full-page="">
                <ExternalLinkIcon /> Open full page
              </a>
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={close} aria-label="Close">
              <XIcon />
            </Button>
          </div>
        </div>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto" onClickCapture={onClickCapture}>
          {/* Back links lead to the list the drawer already sits on. */}
          <div className="space-y-6 px-4 py-5 md:px-7 md:py-6 [&_[data-slot=back-link]]:hidden">{children}</div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
