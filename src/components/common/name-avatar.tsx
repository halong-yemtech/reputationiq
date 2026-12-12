import { cn } from "@/lib/utils";

/**
 * Initials on a colour picked from the name, so rows are easy to tell apart
 * at a glance. Decoration only: the name is always written beside it.
 */
export function NameAvatar({ name, size = "md", className }: { name: string; size?: "sm" | "md" | "lg"; className?: string }) {
  const initials = name
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w))
    .slice(0, 2)
    .map((w) => (w.match(/[\p{L}\p{N}]/u)?.[0] ?? "").toUpperCase())
    .join("");
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const slot = (Math.abs(hash) % 7) + 1;
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg font-semibold ring-1 ring-black/5 ring-inset dark:ring-white/10",
        size === "lg" ? "size-10 text-xs" : size === "sm" ? "size-7 text-[10px]" : "size-8 text-[11px]",
        className,
      )}
      style={{
        backgroundColor: `color-mix(in srgb, var(--viz-${slot}) 18%, var(--card))`,
        color: `color-mix(in srgb, var(--viz-${slot}) 65%, var(--foreground))`,
      }}
    >
      {initials || "?"}
    </span>
  );
}
