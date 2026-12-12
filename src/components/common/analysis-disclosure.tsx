"use client";

import { ChartNoAxesColumnIcon, ChevronDownIcon } from "lucide-react";
import { useId, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const EVENT = "riq:analysis-open";

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** Used when local storage is unavailable, so the switch still works until the tab closes. */
const memory = new Map<string, boolean>();

function read(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return memory.get(key) ?? false;
  }
}

/**
 * Header line for a list's statistics with a Show / Hide analysis switch for
 * the charts below it. Whether the charts are open is remembered per list on
 * this device.
 */
export function AnalysisDisclosure({
  storageKey,
  title,
  note,
  children,
  panelClassName,
}: {
  storageKey: string;
  title: ReactNode;
  note?: ReactNode;
  children: ReactNode;
  /** Classes for the open panel, e.g. a maximum height on pages that fit the window. */
  panelClassName?: string;
}) {
  const key = `riq.analysis:${storageKey}`;
  const open = useSyncExternalStore(subscribe, () => read(key), () => false);
  const panelId = useId();
  const toggle = () => {
    try {
      window.localStorage.setItem(key, open ? "0" : "1");
    } catch {
      memory.set(key, !open);
    }
    window.dispatchEvent(new Event(EVENT));
  };

  return (
    <section className="space-y-3" aria-label="Analysis">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-[13px] text-foreground-lighter">
          {title}
          {note ? <span className="ml-1.5">{note}</span> : null}
        </div>
        <Button variant="outline" size="sm" onClick={toggle} aria-expanded={open} aria-controls={panelId}>
          <ChartNoAxesColumnIcon />
          {open ? "Hide analysis" : "Show analysis"}
          <ChevronDownIcon className={cn("transition-transform", open && "rotate-180")} />
        </Button>
      </div>
      <div id={panelId} hidden={!open} className={panelClassName}>
        {open ? children : null}
      </div>
    </section>
  );
}
