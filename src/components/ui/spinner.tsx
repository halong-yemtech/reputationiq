import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"
import { cn } from "cn"

/** Busy indicator. Give it a label when it is the only sign that work is in progress. */
function Spinner({ className, label, ...props }: React.ComponentProps<"svg"> & { label?: string }) {
  return (
    <LoaderCircleIcon
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("size-4 animate-spin text-foreground-lighter", className)}
      {...props}
    />
  )
}

export { Spinner }
