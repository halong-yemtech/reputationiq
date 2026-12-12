import * as React from "react"
import { cn } from "cn"

/** Keyboard key hint, e.g. ⌘K. */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-5 min-w-5 items-center justify-center rounded border border-border-strong bg-surface-200 px-1 font-sans text-[11px] font-medium text-foreground-lighter select-none",
        className
      )}
      {...props}
    />
  )
}

export { Kbd }
