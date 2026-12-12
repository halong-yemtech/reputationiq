import {
  ExternalLinkIcon,
  GlobeIcon,
  IdCardIcon,
  MailIcon,
  MapPinIcon,
  PhoneIcon,
  StarIcon,
  StoreIcon,
  TriangleAlertIcon,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { EnrichmentBadges, type EnrichmentItem } from "@/components/businesses/enrichment-badges";
import { StageBadge } from "@/components/businesses/stage-badge";
import { WebsiteCheckBadges, websiteCheckView } from "@/components/businesses/website-check";
import { NameAvatar } from "@/components/common/name-avatar";
import { SelectableCard } from "@/components/common/selectable";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { RatingPopover } from "@/components/reviews/rating-popover";
import { Badge } from "@/components/ui/badge";
import { LOW_RATING, type BusinessListExtra, type BusinessListRow } from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { formatAuPhone } from "@/lib/format-phone";
import { formatAbn } from "@/lib/identity/abn";
import { cn } from "@/lib/utils";
import type { BusinessView } from "./load";

/* Cells and cards for the All Businesses list (page.tsx). */

const n = (v: number) => v.toLocaleString("en-AU");

export const isLowRated = (b: { rating: number | null }) => b.rating !== null && b.rating < LOW_RATING;

export function Dash() {
  return <span className="text-foreground-lighter">—</span>;
}

export function Avatar({ name, size = "md" }: { name: string; size?: "md" | "lg" }) {
  return <NameAvatar name={name} size={size} />;
}

function addressText(b: BusinessListRow, street: string | null) {
  const locality = [b.suburb, b.state, b.postcode].filter(Boolean).join(" ");
  return [street, locality].filter(Boolean).join(", ");
}

/** The pinned Business cell: avatar, name, the address beneath it, and anything that needs attention. */
export function BusinessCell({ business: b }: { business: BusinessView }) {
  const address = addressText(b, b.extra?.street ?? null);
  const notes: ReactNode[] = [];
  if (b.status !== "active") notes.push(<StatusBadge key="status" tone={toneForStatus(b.status)}>{humanise(b.status)}</StatusBadge>);
  if (b.structure !== "independent") notes.push(<span key="structure" className="truncate">{humanise(b.structure)}</span>);
  if (b.pending_candidates > 0) {
    notes.push(
      <span key="duplicates" className="truncate text-warning">
        {b.pending_candidates} possible duplicate{b.pending_candidates === 1 ? "" : "s"}
      </span>,
    );
  }
  return (
    <div className="flex w-80 items-center gap-3">
      <Avatar name={b.display_name} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href={`/businesses/${b.id}`}
            title={b.display_name}
            className="truncate font-medium text-foreground hover:text-brand-link hover:underline"
          >
            {b.display_name}
          </Link>
          {isLowRated(b) ? (
            <StatusBadge tone="warning" className="shrink-0">
              <TriangleAlertIcon aria-hidden />
              Low rating
            </StatusBadge>
          ) : null}
        </div>
        <p className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-foreground-lighter" title={address || undefined}>
          <MapPinIcon className="size-3 shrink-0" aria-hidden />
          <span className="sr-only">Address: </span>
          <span className="truncate">{address || "No address on record"}</span>
        </p>
        {notes.length > 0 ? (
          <div data-secondary className="mt-1 flex items-center gap-1.5 overflow-hidden text-xs text-foreground-lighter">
            {notes}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function RatingCell({ business: b }: { business: BusinessView }) {
  return (
    <div className="flex flex-col items-start gap-0.5">
      <RatingPopover businessId={b.id} name={b.display_name} rating={b.rating} provider={b.snapshot_provider_key} />
      {isLowRated(b) ? (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warning">
          <TriangleAlertIcon className="size-3" aria-hidden />
          Below {LOW_RATING}
        </span>
      ) : null}
    </div>
  );
}

/** Review count on the listing, how many were retrieved, and how many of those are 1–2 stars. */
export function ReviewsCell({ business: b }: { business: BusinessView }) {
  const r = b.extra?.reviews;
  const retrieved =
    r === undefined ? null : !r || r.dataset === "none" ? "none retrieved" : r.dataset === "complete" ? "all retrieved" : `${n(r.retrieved)} retrieved`;
  return (
    <div className="text-right">
      <div className="font-medium text-foreground tabular-nums">{b.review_count != null ? n(b.review_count) : "—"}</div>
      {retrieved ? (
        <div data-secondary className="text-[11px] text-foreground-lighter">
          {retrieved}
        </div>
      ) : null}
      {r?.negative ? (
        <div className="text-[11px] font-medium text-warning tabular-nums" title="Retrieved reviews with 1 or 2 stars">
          {n(r.negative)} low-rated (1–2★)
        </div>
      ) : null}
    </div>
  );
}

export function PhonesCell({ business: b, extra }: { business: BusinessListRow; extra: BusinessListExtra | undefined }) {
  const others = extra?.phones ?? [];
  const main = b.phone_e164 ?? others[0];
  if (!main) return <Dash />;
  const rest = b.phone_e164 ? others : others.slice(1);
  const source = !b.phone_e164
    ? "Contact"
    : extra?.source === "manual"
      ? "Staff"
      : extra?.source === "import"
        ? "Import"
        : b.snapshot_provider_key
          ? humanise(b.snapshot_provider_key)
          : null;
  return (
    <div className="flex items-center gap-1.5">
      <PhoneIcon className="size-3 shrink-0 text-foreground-lighter" aria-hidden />
      <span className="text-foreground tabular-nums">{formatAuPhone(main)}</span>
      {source ? (
        <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">
          {source}
        </Badge>
      ) : null}
      {rest.length > 0 ? (
        <span className="text-xs text-foreground-lighter" title={rest.map(formatAuPhone).join(", ")}>
          +{rest.length}
          <span className="sr-only"> more: {rest.map(formatAuPhone).join(", ")}</span>
        </span>
      ) : null}
    </div>
  );
}

export function EmailsCell({ extra }: { extra: BusinessListExtra | undefined }) {
  if (!extra) return <Dash />;
  if (extra.emails === null) return <span className="text-xs text-foreground-lighter">Needs contacts access</span>;
  if (extra.emails.length === 0) return <Dash />;
  const [firstEmail, ...rest] = extra.emails;
  return (
    <div className="flex w-56 items-center gap-1.5">
      <MailIcon className="size-3 shrink-0 text-foreground-lighter" aria-hidden />
      <span className="truncate text-foreground" title={extra.emails.join(", ")}>
        {firstEmail}
      </span>
      {rest.length > 0 ? (
        <span className="shrink-0 rounded bg-surface-200 px-1 text-[10px] text-foreground-light">
          +{rest.length}
          <span className="sr-only"> more: {rest.join(", ")}</span>
        </span>
      ) : null}
    </div>
  );
}

function WebsiteLink({ domain, className }: { domain: string; className?: string }) {
  return (
    <a
      href={`https://${domain}`}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={cn("inline-flex min-w-0 items-center gap-1 text-brand-link hover:underline", className)}
    >
      <span className="truncate">{domain}</span>
      <ExternalLinkIcon className="size-3 shrink-0 opacity-70" aria-hidden />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

/** The website address, and beneath it whether the domain exists and the site responds. */
export function WebsiteCell({ business: b }: { business: BusinessView }) {
  if (!b.website_domain) return <Dash />;
  return (
    <div className="flex w-52 flex-col items-start gap-1">
      <WebsiteLink domain={b.website_domain} className="max-w-full" />
      <WebsiteCheckBadges check={b.websiteCheck} />
    </div>
  );
}

/** Which data the record has, for the Enrichment column. */
export function enrichment(b: BusinessView): EnrichmentItem[] {
  const x = b.extra;
  const reviews = x?.reviews;
  const site = websiteCheckView(b.websiteCheck);
  return [
    {
      key: "listing",
      label: "Listing",
      icon: StoreIcon,
      level: b.snapshot_provider_key ? "full" : "missing",
      detail: b.snapshot_provider_key ? `Listed on ${humanise(b.snapshot_provider_key)}` : "No current provider listing",
    },
    {
      key: "abn",
      label: "ABN",
      icon: IdCardIcon,
      level: !x ? "unknown" : x.abn ? "full" : "missing",
      detail: !x ? "Not loaded" : x.abn ? formatAbn(x.abn) : "No ABN matched",
    },
    {
      key: "email",
      label: "Email",
      icon: MailIcon,
      level: !x || x.emails === null ? "unknown" : x.emails.length > 0 ? "full" : "missing",
      detail: !x ? "Not loaded" : x.emails === null ? "Needs contacts access" : x.emails.length > 0 ? `${n(x.emails.length)} on record` : "None on record",
    },
    {
      key: "website",
      label: "Website",
      icon: GlobeIcon,
      level: !b.website_domain ? "missing" : site.tone === "ok" || site.tone === "none" ? "full" : "partial",
      detail: !b.website_domain ? "None on record" : site.tone === "none" ? b.website_domain : `${b.website_domain} · ${site.summary.toLowerCase()}`,
    },
    {
      key: "reviews",
      label: "Reviews",
      icon: StarIcon,
      level: !x || reviews === undefined ? "unknown" : !reviews || reviews.dataset === "none" ? "missing" : reviews.dataset === "complete" ? "full" : "partial",
      detail: !x
        ? "Not loaded"
        : reviews === undefined
          ? "Needs review access"
          : !reviews || reviews.dataset === "none"
            ? "None retrieved"
            : reviews.dataset === "complete"
              ? `All ${n(reviews.retrieved)} retrieved`
              : `${n(reviews.retrieved)} retrieved (a sample)`,
    },
  ];
}

/** A business as a card (the Cards view). Its top area opens the record; anywhere else selects it. */
export function BusinessCard({ business: b }: { business: BusinessView }) {
  const x = b.extra;
  const low = isLowRated(b);
  const address = addressText(b, x?.street ?? null);
  const phone = b.phone_e164 ?? x?.phones?.[0] ?? null;
  const email = x?.emails?.[0] ?? null;
  return (
    <SelectableCard
      id={b.id}
      href={`/businesses/${b.id}`}
      className={cn("flex h-full flex-col overflow-hidden", low && "border-warning/50")}
    >
      {low ? <div aria-hidden className="h-1 bg-warning" /> : null}
      <div className="flex flex-1 flex-col gap-3 p-3.5">
        <div data-open-record className="flex items-start gap-3">
          <Avatar name={b.display_name} size="lg" />
          <div className="min-w-0 flex-1">
            <Link
              href={`/businesses/${b.id}`}
              title={b.display_name}
              className="block truncate font-medium text-foreground hover:text-brand-link hover:underline"
            >
              {b.display_name}
            </Link>
            <p className="truncate text-xs text-foreground-lighter">{industryName(b.industry_key) || "No industry"}</p>
            <p className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-foreground-lighter" title={address || undefined}>
              <MapPinIcon className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{address || "No address on record"}</span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StageBadge stage={b.stage} />
          {low ? (
            <StatusBadge tone="warning">
              <TriangleAlertIcon aria-hidden />
              Low rating
            </StatusBadge>
          ) : null}
        </div>
        <div className="flex items-start justify-between gap-2 rounded-lg bg-surface-100 px-2.5 py-2 text-[13px]">
          <RatingCell business={b} />
          <ReviewsCell business={b} />
        </div>
        <dl className="grid gap-1 text-[13px]">
          <CardLine icon={PhoneIcon} label="Phone">
            {phone ? <span className="tabular-nums">{formatAuPhone(phone)}</span> : <Dash />}
          </CardLine>
          <CardLine icon={GlobeIcon} label="Website">
            {b.website_domain ? (
              <WebsiteLink domain={b.website_domain} />
            ) : (
              <Dash />
            )}
          </CardLine>
          <CardLine icon={MailIcon} label="Email">
            {email ? (
              <span className="truncate" title={x?.emails?.join(", ")}>
                {email}
              </span>
            ) : x?.emails === null ? (
              <span className="text-xs text-foreground-lighter">Needs contacts access</span>
            ) : (
              <Dash />
            )}
          </CardLine>
        </dl>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
          <EnrichmentBadges items={enrichment(b)} />
          {b.website_domain ? <WebsiteCheckBadges check={b.websiteCheck} /> : null}
        </div>
      </div>
    </SelectableCard>
  );
}

function CardLine({ icon: Icon, label, children }: { icon: typeof PhoneIcon; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <dt className="shrink-0 text-foreground-lighter">
        <Icon className="size-3.5" aria-hidden />
        <span className="sr-only">{label}</span>
      </dt>
      <dd className="flex min-w-0 items-center text-foreground">{children}</dd>
    </div>
  );
}
