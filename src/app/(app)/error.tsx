"use client";

import { RotateCwIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useTransition } from "react";
import { Button } from "@/components/ui/button";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [pending, start] = useTransition();
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-4 rounded-xl border bg-card px-6 py-16 text-center shadow-card">
      <span className="flex size-16 items-center justify-center rounded-full bg-destructive/8" aria-hidden>
        <span className="flex size-11 items-center justify-center rounded-xl border border-destructive/25 bg-card shadow-card">
          <TriangleAlertIcon className="size-5 text-destructive" />
        </span>
      </span>
      <div className="max-w-md space-y-1.5">
        <h1 className="text-[15px] font-semibold text-heading">This page could not be loaded</h1>
        <p className="text-[13px] leading-relaxed text-foreground-lighter">
          Nothing was changed. The error has been logged
          {error.digest ? (
            <>
              {" "}
              (reference <span className="font-mono text-foreground-light">{error.digest}</span>)
            </>
          ) : null}
          . Try again; if it keeps happening, check Settings → Automation → System health.
        </p>
      </div>
      <Button variant="outline" loading={pending} onClick={() => start(() => reset())}>
        <RotateCwIcon /> Try again
      </Button>
    </div>
  );
}
