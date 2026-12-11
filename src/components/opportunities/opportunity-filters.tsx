import { SearchIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { OpportunityFilters as Filters } from "@/lib/data/queries";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";

const ANY = "any";

/** Plain GET form: filters live in the URL. `leads` hides the status filter (leads are qualified). */
export function OpportunityFilters({ filters, action, leads = false }: { filters: Filters; action: string; leads?: boolean }) {
  return (
    <form method="get" action={action} className="flex flex-wrap items-end gap-2">
      {leads ? (
        <Select name="owner" defaultValue={filters.owner === "me" ? "me" : ANY}>
          <SelectTrigger className="w-40" aria-label="Owner">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Any owner</SelectItem>
            <SelectItem value="me">Mine</SelectItem>
          </SelectContent>
        </Select>
      ) : (
        <>
          <Select name="status" defaultValue={filters.status ?? "open"}>
            <SelectTrigger className="w-40" aria-label="Status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="assessed">Assessed</SelectItem>
              <SelectItem value="qualified">Qualified</SelectItem>
              <SelectItem value="disqualified">Disqualified</SelectItem>
              <SelectItem value="all">Any status</SelectItem>
            </SelectContent>
          </Select>
          <Select name="compliance" defaultValue={filters.compliance ?? "all"}>
            <SelectTrigger className="w-48" aria-label="Compliance">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any compliance</SelectItem>
              <SelectItem value="eligible">Eligible</SelectItem>
              <SelectItem value="needs_review">Needs review</SelectItem>
              <SelectItem value="ineligible">Ineligible</SelectItem>
            </SelectContent>
          </Select>
        </>
      )}
      <Select name="state" defaultValue={filters.state ?? ANY}>
        <SelectTrigger className="w-44" aria-label="State">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>All states</SelectItem>
          {AU_STATES.map((s) => (
            <SelectItem key={s.code} value={s.code}>
              {s.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select name="industry_key" defaultValue={filters.industry_key ?? ANY}>
        <SelectTrigger className="w-48" aria-label="Industry">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>All industries</SelectItem>
          {INDUSTRIES.map((i) => (
            <SelectItem key={i.key} value={i.key}>
              {i.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select name="sort" defaultValue={filters.sort ?? (leads ? "due" : "score")}>
        <SelectTrigger className="w-48" aria-label="Sort">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="score">Highest score</SelectItem>
          <SelectItem value="value">Highest expected value</SelectItem>
          <SelectItem value="recent">Newest</SelectItem>
          <SelectItem value="due">Next action due</SelectItem>
        </SelectContent>
      </Select>
      <Select name="synthetic" defaultValue={filters.synthetic ?? "all"}>
        <SelectTrigger className="w-40" aria-label="Data source">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Real and synthetic</SelectItem>
          <SelectItem value="real">Real only</SelectItem>
          <SelectItem value="synthetic">Synthetic only</SelectItem>
        </SelectContent>
      </Select>
      <Button type="submit" variant="outline">
        <SearchIcon /> Filter
      </Button>
      <Button variant="ghost" asChild>
        <Link href={action}>Reset</Link>
      </Button>
    </form>
  );
}
