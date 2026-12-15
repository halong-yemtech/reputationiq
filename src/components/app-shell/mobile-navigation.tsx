"use client";

import { MenuIcon } from "lucide-react";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { SidebarNavigation } from "./app-sidebar";
import { BrandMark } from "./brand-mark";

/** Full navigation in a drawer, for screens too narrow for the sidebar. */
export function MobileNavigation({ permissions }: { permissions: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="Open navigation">
          <MenuIcon />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        className="dark surface-navy flex w-72 flex-col gap-0 overflow-hidden bg-sidebar p-0 text-foreground data-[side=left]:inset-y-2 data-[side=left]:left-2 data-[side=left]:h-auto data-[side=left]:rounded-xl data-[side=left]:border"
      >
        <SheetHeader className="border-b px-4 py-3">
          <SheetTitle>
            <BrandMark withName />
          </SheetTitle>
          <SheetDescription className="sr-only">All sections and pages.</SheetDescription>
        </SheetHeader>
        <Suspense>
          <SidebarNavigation permissions={permissions} onNavigate={() => setOpen(false)} />
        </Suspense>
      </SheetContent>
    </Sheet>
  );
}
