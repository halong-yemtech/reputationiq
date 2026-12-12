"use client";

import { ArrowDownUpIcon, EyeOffIcon, MessageSquareTextIcon, SearchIcon, ShieldAlertIcon, StarIcon, XIcon } from "lucide-react";
import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { StarRating } from "@/components/common/star-rating";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import type { BusinessReview } from "@/lib/data/queries";
import { cn } from "@/lib/utils";

/*
 * A business's stored reviews, to read and narrow down: search the text and
 * reviewer, filter by star score (each score shows how many reviews have it),
 * show only reviews with text or only potential violations, and sort. Review
 * text is data: it is rendered as text, never as markup or instructions.
 * A review the latest retrieval did not return is labelled as such and never
 * treated as removed.
 */

type Stars = 1 | 2 | 3 | 4 | 5;
type Sort = "newest" | "oldest" | "lowest" | "highest";

const SCORES: Stars[] = [5, 4, 3, 2, 1];
const PAGE = 40;
const SORTS: { value: Sort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "lowest", label: "Lowest rated" },
  { value: "highest", label: "Highest rated" },
];

const n = (v: number) => v.toLocaleString("en-AU");

function eligibility(r: BusinessReview): string | null {
  return r.assessment ? (r.assessment.verified_eligibility ?? r.assessment.eligibility) : null;
}

/** "6 days ago", "3 months ago": coarse, as review sites show it; the exact date is in the title. */
function ago(iso: string, now: number): string {
  const days = Math.floor((now - new Date(iso).getTime()) / 86_400_000);
  if (days < 1) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 30) return `${Math.floor(days / 7)} week${days < 14 ? "" : "s"} ago`;
  if (days < 365) return `${Math.floor(days / 30)} month${days < 60 ? "" : "s"} ago`;
  const years = Math.floor(days / 365);
  return `${years} year${years === 1 ? "" : "s"} ago`;
}

/** The text with each match of the search marked; plain text throughout. */
function highlight(text: string, query: string): ReactNode {
  if (!query) return text;
  const lower = text.toLocaleLowerCase();
  const needle = query.toLocaleLowerCase();
  const parts: ReactNode[] = [];
  let pos = 0;
  for (let at = lower.indexOf(needle); at !== -1 && parts.length < 200; at = lower.indexOf(needle, at + needle.length)) {
    if (at > pos) parts.push(text.slice(pos, at));
    parts.push(
      <mark key={at} className="rounded-sm bg-brand/20 px-0.5 text-foreground">
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    pos = at + needle.length;
  }
  if (pos < text.length) parts.push(text.slice(pos));
  return parts;
}

export function ReviewBrowser({
  reviews,
  capped = false,
  className,
}: {
  reviews: BusinessReview[];
  /** True when there are more stored reviews than were loaded. */
  capped?: boolean;
  className?: string;
}) {
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const [stars, setStars] = useState<Stars | "all">("all");
  const [textOnly, setTextOnly] = useState(false);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [sort, setSort] = useState<Sort>("newest");
  const [shown, setShown] = useState(PAGE);
  const [now] = useState(() => Date.now());

  // Everything but the star filter, so each score's count says what choosing it would show.
  const matching = useMemo(() => {
    const needle = query.toLocaleLowerCase();
    return reviews.filter(
      (r) =>
        (!textOnly || Boolean(r.review_text?.trim())) &&
        (!flaggedOnly || eligibility(r) === "potentially_eligible") &&
        (!needle ||
          (r.review_text ?? "").toLocaleLowerCase().includes(needle) ||
          (r.author_label ?? "").toLocaleLowerCase().includes(needle)),
    );
  }, [reviews, query, textOnly, flaggedOnly]);

  const counts = useMemo(() => {
    const by: Record<Stars, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of matching) by[r.rating as Stars] += 1;
    return by;
  }, [matching]);

  const withText = useMemo(() => reviews.filter((r) => Boolean(r.review_text?.trim())).length, [reviews]);
  const flagged = useMemo(() => reviews.filter((r) => eligibility(r) === "potentially_eligible").length, [reviews]);

  const list = useMemo(() => {
    const rows = stars === "all" ? matching : matching.filter((r) => r.rating === stars);
    const byDate = (a: BusinessReview, b: BusinessReview) => b.published_at.localeCompare(a.published_at);
    switch (sort) {
      case "oldest":
        return rows.toSorted((a, b) => -byDate(a, b));
      case "lowest":
        return rows.toSorted((a, b) => a.rating - b.rating || byDate(a, b));
      case "highest":
        return rows.toSorted((a, b) => b.rating - a.rating || byDate(a, b));
      default:
        return rows;
    }
  }, [matching, stars, sort]);

  const filtering = Boolean(query) || stars !== "all" || textOnly || flaggedOnly;
  const reset = () => {
    setSearch("");
    setStars("all");
    setTextOnly(false);
    setFlaggedOnly(false);
    setShown(PAGE);
  };
  const choose = (value: Stars | "all") => {
    setStars((current) => (current === value && value !== "all" ? "all" : value));
    setShown(PAGE);
  };

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className="space-y-2.5 border-b px-4 py-3">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-foreground-lighter" aria-hidden />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setShown(PAGE);
            }}
            placeholder="Search the reviews and reviewers"
            aria-label="Search the reviews and reviewers"
            maxLength={120}
            className="h-8 w-full rounded-lg border border-border-strong bg-card pr-8 pl-8 text-[13px] text-foreground outline-none placeholder:text-foreground-lighter focus-visible:border-brand-button-border focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-search-cancel-button]:hidden"
          />
          {search ? (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-foreground-lighter hover:text-foreground"
              aria-label="Clear the search"
            >
              <XIcon className="size-3.5" />
            </button>
          ) : null}
        </div>

        <div role="group" aria-label="Filter by star score" className="flex flex-wrap gap-1.5">
          <Chip pressed={stars === "all"} onClick={() => choose("all")} label={`All scores, ${n(matching.length)} reviews`}>
            All <Count>{n(matching.length)}</Count>
          </Chip>
          {SCORES.map((s) => (
            <Chip
              key={s}
              pressed={stars === s}
              disabled={counts[s] === 0 && stars !== s}
              onClick={() => choose(s)}
              label={`${s} star${s === 1 ? "" : "s"}, ${n(counts[s])} review${counts[s] === 1 ? "" : "s"}`}
            >
              {s}
              <StarIcon className="size-3 fill-rating text-rating" aria-hidden />
              <Count>{n(counts[s])}</Count>
            </Chip>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Chip pressed={textOnly} onClick={() => (setTextOnly((v) => !v), setShown(PAGE))} label={`Only reviews with text, ${n(withText)}`}>
            <MessageSquareTextIcon className="size-3.5" aria-hidden />
            With text <Count>{n(withText)}</Count>
          </Chip>
          {flagged > 0 ? (
            <Chip
              pressed={flaggedOnly}
              onClick={() => (setFlaggedOnly((v) => !v), setShown(PAGE))}
              label={`Only potential policy violations, ${n(flagged)}`}
            >
              <ShieldAlertIcon className="size-3.5" aria-hidden />
              Potential violations <Count>{n(flagged)}</Count>
            </Chip>
          ) : null}
          <label className="ml-auto inline-flex items-center gap-1 text-xs text-foreground-lighter">
            <ArrowDownUpIcon className="size-3.5" aria-hidden />
            <span className="sr-only">Sort the reviews</span>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}
              className="h-7 rounded-md border bg-card px-1.5 text-xs text-foreground-light outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              {SORTS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <p className="sr-only" aria-live="polite">
        {n(list.length)} review{list.length === 1 ? "" : "s"} shown
      </p>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {list.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-[13px] text-foreground-lighter">
            <p>{reviews.length === 0 ? "No reviews are stored for this business." : "No reviews match these filters."}</p>
            {filtering ? (
              <Button variant="outline" size="sm" onClick={reset}>
                Clear filters
              </Button>
            ) : null}
          </div>
        ) : (
          <ul aria-label="Reviews" className="divide-y">
            {list.slice(0, shown).map((r) => (
              <ReviewItem key={r.id} review={r} query={query} now={now} />
            ))}
          </ul>
        )}
        {list.length > shown ? (
          <div className="border-t px-4 py-2.5 text-center">
            <Button variant="ghost" size="sm" onClick={() => setShown((v) => v + PAGE * 2)}>
              Show more ({n(list.length - shown)} left)
            </Button>
          </div>
        ) : null}
        {capped && list.length <= shown ? (
          <p className="border-t px-4 py-2 text-center text-[11px] text-foreground-lighter">
            The newest {n(reviews.length)} stored reviews are shown. Open the business for the rest.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function Count({ children }: { children: ReactNode }) {
  return <span className="font-normal text-foreground-lighter tabular-nums group-aria-pressed/chip:text-brand-link/80">{children}</span>;
}

function Chip({
  pressed,
  disabled,
  onClick,
  label,
  children,
}: {
  pressed: boolean;
  disabled?: boolean;
  onClick: () => void;
  /** The full spoken name, e.g. "4 stars, 12 reviews". */
  label: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "group/chip inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium text-foreground-light transition-colors outline-none hover:bg-surface-200 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-45",
        pressed && "border-brand/50 bg-brand/10 text-brand-link hover:bg-brand/15",
      )}
    >
      {children}
    </button>
  );
}

function ReviewItem({ review: r, query, now }: { review: BusinessReview; query: string; now: number }) {
  const [expanded, setExpanded] = useState(false);
  const text = r.review_text?.trim() ?? "";
  const long = text.length > 260;
  const status = eligibility(r);
  const confirmed = r.assessment?.verification_status === "confirmed" || r.assessment?.verification_status === "corrected";
  const author = r.author_label?.trim() || "Reviewer";
  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-200 text-[11px] font-semibold text-foreground-light"
        >
          {author.charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline justify-between gap-2">
            <p className="truncate text-[13px] font-medium text-foreground">{highlight(author, query)}</p>
            <time dateTime={r.published_at} title={new Date(r.published_at).toLocaleString("en-AU")} className="shrink-0 text-[11px] text-foreground-lighter">
              {ago(r.published_at, now)}
            </time>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
            <StarRating value={r.rating} precision={0} showValue={false} size="xs" label={`${r.rating} out of 5 stars`} />
            {status === "potentially_eligible" ? (
              <StatusBadge tone="warning" className="h-4.5 text-[10px]">
                Potential violation{confirmed ? ", confirmed by a person" : ""}
              </StatusBadge>
            ) : status === "needs_review" ? (
              <StatusBadge tone="info" className="h-4.5 text-[10px]">
                Needs review
              </StatusBadge>
            ) : null}
            {r.last_observation === "not_returned" ? (
              <span className="inline-flex items-center gap-1 text-[10px] text-foreground-lighter" title="The latest retrieval did not return this review. That does not mean it was removed.">
                <EyeOffIcon className="size-3" aria-hidden />
                Not in latest retrieval
              </span>
            ) : null}
          </div>
          {text ? (
            <p className={cn("mt-1.5 text-[13px] leading-relaxed break-words whitespace-pre-line text-foreground-light", !expanded && long && "line-clamp-4")}>
              {highlight(text, query)}
            </p>
          ) : (
            <p className="mt-1.5 text-xs text-foreground-lighter italic">Rating only, no text</p>
          )}
          {long ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="mt-1 text-xs font-medium text-brand-link hover:underline"
              aria-expanded={expanded}
            >
              {expanded ? "Show less" : "Read more"}
            </button>
          ) : null}
        </div>
      </div>
    </li>
  );
}
