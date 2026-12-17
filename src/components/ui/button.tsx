import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"
import { LoaderCircleIcon } from "lucide-react"

/**
 * Compact, bordered controls. `default` is the navy primary action; `outline`
 * is the neutral bordered button used for most secondary actions. `loading`
 * disables the button and shows a spinner in place of its icon while its
 * action runs.
 */
const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border text-sm font-medium whitespace-nowrap transition-[background-color,border-color,color,scale] duration-200 ease-out outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-safe:active:not-aria-[haspopup]:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/30 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "border-brand-button-border bg-brand-button text-brand-button-foreground hover:border-brand hover:bg-brand-button-hover",
        outline:
          "border-border-strong bg-surface-100 text-foreground shadow-xs hover:border-foreground-muted hover:bg-surface-200 aria-expanded:bg-surface-200",
        secondary:
          "border-transparent bg-foreground text-background hover:bg-foreground/90",
        ghost:
          "border-transparent text-foreground-light hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground",
        destructive:
          "border-destructive/40 bg-destructive/10 text-destructive hover:border-destructive/70 hover:bg-destructive/20 focus-visible:ring-destructive/40",
        link: "border-transparent text-brand-link underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-8 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-6 gap-1 px-2 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 px-2.5 text-xs has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-2 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        icon: "size-8",
        "icon-xs": "size-6 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  loading = false,
  disabled,
  children,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** The button's action is running: disabled, with a spinner. */
    loading?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      data-loading={loading || undefined}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      // While loading, the spinner stands in for the button's own leading icon.
      className={cn(buttonVariants({ variant, size, className }), loading && "[&>svg:not([data-spinner])]:hidden")}
      {...props}
    >
      {/* A slotted child (asChild) must stay the only child. */}
      {asChild ? (
        children
      ) : (
        <>
          {loading ? <LoaderCircleIcon data-spinner aria-hidden className="animate-spin" /> : null}
          {children}
        </>
      )}
    </Comp>
  )
}

export { Button, buttonVariants }
