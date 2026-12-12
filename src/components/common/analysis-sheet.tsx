"use client";

import { ChartNoAxesColumnIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

/**
 * Breakdown charts in a side panel, opened from a compact statistics strip,
 * so they never push the table down. The charts are rendered on the server and
 * mounted when the panel opens.
 */
export function AnalysisSheet({
  title,
  description,
  children,
  size = "default",
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  /** Match the buttons beside it: "sm" in compact headers and strips. */
  size?: "default" | "sm";
}) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline" size={size}>
          <ChartNoAxesColumnIcon /> Analysis
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
        <SheetHeader className="border-b">
          <SheetTitle>{title}</SheetTitle>
          {description ? <SheetDescription>{description}</SheetDescription> : null}
        </SheetHeader>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
