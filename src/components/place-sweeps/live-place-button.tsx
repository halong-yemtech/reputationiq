"use client";

import { RadioTowerIcon } from "lucide-react";
import { LiveListingPanel } from "@/components/places/live-listing-panel";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

/**
 * A swept place's live listing in a side panel. Nothing loads until the
 * person asks inside the panel (each load is one provider call).
 */
export function LivePlaceButton({ organisationId, placeId, label }: { organisationId: string; placeId: string; label: string }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={`Show the live listing for ${label}`}>
          <RadioTowerIcon /> Live
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader className="border-b">
          <SheetTitle>{label}</SheetTitle>
          <SheetDescription className="font-mono text-xs break-all">{placeId}</SheetDescription>
        </SheetHeader>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-4">
          <LiveListingPanel organisationId={organisationId} placeId={placeId} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
