import { SearchIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AssessmentFilters as Filters } from "@/lib/data/queries";
import { CLASSIFICATION_INFO, CLASSIFICATIONS } from "@/lib/intelligence/classification";

const ANY = "any";

/** Plain GET form: filters live in the URL. */
export function AssessmentFilters({ filters, action }: { filters: Filters; action: string }) {
  return (
    <form method="get" action={action} className="flex flex-wrap items-end gap-2">
      <Select name="classification" defaultValue={filters.classification ?? ANY}>
        <SelectTrigger className="w-60" aria-label="Classification">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>All classifications</SelectItem>
          {CLASSIFICATIONS.map((c) => (
            <SelectItem key={c} value={c}>
              {CLASSIFICATION_INFO[c].label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select name="eligibility" defaultValue={filters.eligibility ?? ANY}>
        <SelectTrigger className="w-56" aria-label="Eligibility">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>Any eligibility</SelectItem>
          <SelectItem value="potentially_eligible">Potential violation</SelectItem>
          <SelectItem value="needs_review">Needs legal or records review</SelectItem>
          <SelectItem value="not_eligible">Not grounds for a dispute</SelectItem>
        </SelectContent>
      </Select>
      <Select name="verification" defaultValue={filters.verification ?? "all"}>
        <SelectTrigger className="w-48" aria-label="Verification">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Any verification</SelectItem>
          <SelectItem value="unverified">Not verified</SelectItem>
          <SelectItem value="confirmed">Confirmed</SelectItem>
          <SelectItem value="corrected">Corrected</SelectItem>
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
