import { SearchIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import type { BusinessFilters as Filters } from "@/lib/data/queries";

const ANY = "any";

/** Plain GET form: filters live in the URL, so results can be bookmarked and work without JavaScript. */
export function BusinessFilters({ filters }: { filters: Filters }) {
  return (
    <form method="get" action="/businesses" className="flex flex-wrap items-end gap-2">
      <div className="min-w-56 flex-1">
        <label htmlFor="q" className="sr-only">
          Search
        </label>
        <Input id="q" name="q" defaultValue={filters.q ?? ""} placeholder="Name, phone, website, postcode or ABN" />
      </div>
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
      <Select name="status" defaultValue={filters.status ?? "active"}>
        <SelectTrigger className="w-36" aria-label="Status">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="active">Active</SelectItem>
          <SelectItem value="merged">Merged</SelectItem>
          <SelectItem value="archived">Archived</SelectItem>
          <SelectItem value="all">Any status</SelectItem>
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
        <Link href="/businesses">Reset</Link>
      </Button>
    </form>
  );
}
