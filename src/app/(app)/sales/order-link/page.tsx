import { Link2Icon, SearchIcon, TriangleAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { CopyButton } from "@/components/orders/order-workflow";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fetchOrderPageSettings } from "@/lib/data/queries";
import { fetchOrderLinkBusinesses } from "@/lib/data/sales";
import { industryName } from "@/lib/discovery/reference";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Order link" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * A business's personal order link, to send by hand or read out on a call.
 * The page lists the qualified leads, or any business found by name. The
 * link opens the website's order page for that business with its 1–3 star
 * reviews ready to select.
 */
export default async function OrderLinkPage(props: PageProps<"/sales/order-link">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read")) return <AccessDenied permission="opportunities.read" />;
  const q = (first((await props.searchParams).q) ?? "").trim().slice(0, 100);

  const client = await createClient();
  const [settings, businesses] = await Promise.all([
    fetchOrderPageSettings(client, org.organisation_id),
    can(org, "businesses.read") ? fetchOrderLinkBusinesses(client, org.organisation_id, q) : Promise.resolve([]),
  ]);
  const baseUrl = settings?.base_url ?? null;
  const enabled = settings?.enabled ?? false;
  const linkFor = (id: string) => (baseUrl ? `${baseUrl}/order/${id}` : null);
  const searching = q.length >= 2;

  const rows: DataRow[] = businesses.map((b) => {
    const link = linkFor(b.id);
    return {
      id: b.id,
      search: `${b.name} ${b.location} ${b.industry_key ? industryName(b.industry_key) : ""}`,
      sort: { business: b.name, lead: b.lead_status },
      export: { business: b.name, link },
      cells: {
        business: (
          <div className="min-w-0">
            <Link href={`/businesses/${b.id}`} className="font-medium text-brand-link hover:underline">
              {b.name}
            </Link>
            <div className="text-xs text-foreground-lighter">
              {[b.location, b.industry_key ? industryName(b.industry_key) : null].filter(Boolean).join(" · ")}
            </div>
          </div>
        ),
        lead: b.lead_status ? (
          <StatusBadge tone={toneForStatus(b.lead_status)}>{humanise(b.lead_status)}</StatusBadge>
        ) : (
          <span className="text-xs text-foreground-lighter">Not a lead</span>
        ),
        link: link ? (
          <a href={link} target="_blank" rel="noreferrer" className="block max-w-96 truncate font-mono text-[11px] text-brand-link hover:underline">
            {link}
          </a>
        ) : (
          <span className="text-xs text-foreground-lighter">No website address set</span>
        ),
        actions: link ? <CopyButton value={link} label="Copy link" /> : null,
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Order link"
        description="Each business has a personal order link: its 1–3 star reviews, ready to select, at AUD 19 per review that Google removes. Send it by hand or read it out on a call. Campaign emails add it for you."
      />
      {!baseUrl ? (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>The website&apos;s address is not set</AlertTitle>
          <AlertDescription>
            Links cannot be made until an owner sets the website&apos;s address under{" "}
            <Link href="/admin/email" className="text-brand-link hover:underline">
              Settings → Email
            </Link>
            .
          </AlertDescription>
        </Alert>
      ) : !enabled ? (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>The order page is turned off</AlertTitle>
          <AlertDescription>
            The links below open the website, but it takes no orders until an owner turns the order page on under{" "}
            <Link href="/admin/email" className="text-brand-link hover:underline">
              Settings → Email
            </Link>
            .
          </AlertDescription>
        </Alert>
      ) : null}
      <form method="get" className="flex max-w-xl items-center gap-2" role="search">
        <label htmlFor="order-link-q" className="sr-only">
          Find a business
        </label>
        <Input id="order-link-q" name="q" defaultValue={q} placeholder="Find any business by name" maxLength={100} />
        <Button type="submit" variant="outline">
          <SearchIcon /> Find
        </Button>
        {searching ? (
          <Button asChild variant="ghost">
            <Link href="/sales/order-link">Clear</Link>
          </Button>
        ) : null}
      </form>
      {!can(org, "businesses.read") ? (
        <AccessDenied permission="businesses.read" />
      ) : (
        <DataTable
          noun="businesses"
          searchPlaceholder={searching ? "Filter these results" : "Filter qualified leads"}
          columns={[
            { key: "business", header: "Business", sortable: true },
            { key: "lead", header: "Lead", sortable: true, hideBelow: "md" },
            { key: "link", header: "Personal order link" },
            { key: "actions", header: "Actions", srOnlyHeader: true },
          ]}
          rows={rows}
          empty={
            <EmptyState
              icon={Link2Icon}
              title={searching ? "No business found" : "No qualified leads"}
              description={
                searching
                  ? "Try part of the name. Only businesses in the CRM have an order link."
                  : "Qualified leads are listed here. Find any other business by name above."
              }
            />
          }
        />
      )}
    </>
  );
}
