import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

/**
 * Compact status label. Always carries text, so status never relies on colour
 * alone; the leading dot repeats the tone for quick scanning.
 */
const DOT = "before:size-1.5 before:shrink-0 before:rounded-full before:bg-current before:content-['']"
const badgeVariants = cva(
  "group/badge inline-flex h-5.5 w-fit shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-md border px-2 text-xs leading-none font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 [&>svg]:pointer-events-none [&>svg]:size-3! has-[>svg]:before:hidden",
  {
    variants: {
      variant: {
        default: `border-border-strong bg-surface-200 text-foreground-light ${DOT}`,
        success: `border-success/30 bg-success/10 text-success ${DOT}`,
        info: `border-info/30 bg-info/10 text-info ${DOT}`,
        warning: `border-warning/30 bg-warning/10 text-warning ${DOT}`,
        destructive: `border-destructive/30 bg-destructive/10 text-destructive ${DOT}`,
        outline: "border-border-strong bg-transparent text-foreground-light",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        ghost: "border-transparent bg-transparent text-foreground-lighter",
        link: "border-transparent text-brand-link underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
