import { cn } from "@/lib/utils";
import { LOGO_ICON, LOGO_WORDMARK } from "@/lib/brand/logo";

/**
 * Product logo: the magnifier mark, optionally with the wordmark. The navy
 * parts use the `logo-ink` token (navy on light surfaces, white in the navy
 * sidebar, light in the dark theme); the star, tick, "IQ" and sparkle stay
 * emerald. Screen readers get the plain name when the wordmark shows.
 */
export function BrandMark({ withName = false, className }: { withName?: boolean; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <svg viewBox={LOGO_ICON.viewBox} className="size-7 shrink-0" aria-hidden>
        <path d={LOGO_ICON.ink} className="fill-logo-ink" />
        <path d={LOGO_ICON.accent} className="fill-logo-accent" />
      </svg>
      {withName ? (
        <>
          <svg viewBox={LOGO_WORDMARK.viewBox} className="h-4 w-auto" aria-hidden>
            <path d={LOGO_WORDMARK.ink} className="fill-logo-ink" />
            <path d={LOGO_WORDMARK.accent} className="fill-logo-accent" />
          </svg>
          <span className="sr-only">ReputationIQ</span>
        </>
      ) : null}
    </span>
  );
}
