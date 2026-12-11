"use client";

import { MenuIcon } from "lucide-react";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { MenuGroup, PageLink, PlannedItem } from "./app-navigation";
import { isActiveHref, visibleNavigation } from "./navigation";

/** Full navigation in a drawer, for screens too narrow for the section menu. */
export function MobileNavigation({ permissions }: { permissions: string[] }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const groups = visibleNavigation(permissions);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="Open navigation">
          <MenuIcon />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-72 gap-0 overflow-y-auto bg-sidebar p-0">
        <SheetHeader className="border-b px-4 py-3">
          <SheetTitle className="text-sm">Navigation</SheetTitle>
          <SheetDescription className="sr-only">All sections. Planned items show the phase they arrive in.</SheetDescription>
        </SheetHeader>
        <nav aria-label="All sections" className="space-y-6 px-3 py-4">
          {groups.map((group) => (
            <MenuGroup key={group.key} title={group.title}>
              {group.items.map((item) =>
                item.href ? (
                  <PageLink
                    key={item.title}
                    item={item}
                    active={isActiveHref(pathname, item.href)}
                    onNavigate={() => setOpen(false)}
                  />
                ) : (
                  <PlannedItem key={item.title} item={item} />
                ),
              )}
            </MenuGroup>
          ))}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
