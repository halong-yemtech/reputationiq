import type { ToolbarFilter } from "@/components/common/list-toolbar";
import { encodeOpportunityCursor, type OpportunityCursor, type OpportunityFilters } from "@/lib/data/queries";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { nextPageHref, pageNumber } from "@/lib/paging";

type View = "opportunities" | "leads";

const SORT_OPTIONS = [
  { value: "score", label: "Highest score" },
  { value: "value", label: "Highest expected value" },
  { value: "recent", label: "Newest" },
  { value: "due", label: "Next action due" },
];

const defaultSort = (view: View) => (view === "leads" ? "due" : "score");

/** URL-driven filters for the opportunity and lead lists (leads are all qualified, so they filter by owner instead of status). */
export function opportunityToolbarFilters(view: View): ToolbarFilter[] {
  const leading: ToolbarFilter[] =
    view === "leads"
      ? [{ param: "owner", label: "Owner", allLabel: "Any owner", options: [{ value: "me", label: "Mine" }] }]
      : [
          {
            param: "status",
            label: "Status",
            allLabel: "Open",
            defaultValue: "open",
            options: [
              { value: "open", label: "Open" },
              { value: "assessed", label: "Assessed" },
              { value: "qualified", label: "Qualified" },
              { value: "disqualified", label: "Disqualified" },
              { value: "all", label: "Any status" },
            ],
          },
          {
            param: "compliance",
            label: "Compliance",
            allLabel: "Any compliance",
            defaultValue: "all",
            options: [
              { value: "all", label: "Any compliance" },
              { value: "eligible", label: "Eligible" },
              { value: "needs_review", label: "Needs review" },
              { value: "ineligible", label: "Ineligible" },
            ],
          },
        ];
  return [
    ...leading,
    { param: "state", label: "State", allLabel: "All states", options: AU_STATES.map((s) => ({ value: s.code, label: s.name })) },
    { param: "industry_key", label: "Industry", allLabel: "All industries", options: INDUSTRIES.map((i) => ({ value: i.key, label: i.name })) },
    { param: "sort", label: "Sort", allLabel: "Default order", defaultValue: defaultSort(view), options: SORT_OPTIONS },
    {
      param: "synthetic",
      label: "Record type",
      allLabel: "Real and synthetic",
      defaultValue: "all",
      options: [
        { value: "all", label: "Real and synthetic" },
        { value: "real", label: "Real only" },
        { value: "synthetic", label: "Synthetic only" },
      ],
    },
  ];
}

/** Next-page link (keeping the filters in the URL) and whether any filter narrows the list. */
export function opportunityPaging(
  path: string,
  view: View,
  filters: OpportunityFilters,
  nextCursor: OpportunityCursor | null,
  rawPage: string | string[] | undefined,
) {
  const pageNo = filters.cursor ? pageNumber(rawPage) : 1;
  const nextHref = nextPageHref(
    path,
    {
      status: filters.status,
      compliance: filters.compliance,
      sort: filters.sort !== defaultSort(view) ? filters.sort : undefined,
      state: filters.state,
      industry_key: filters.industry_key,
      owner: filters.owner,
      synthetic: filters.synthetic,
    },
    nextCursor ? encodeOpportunityCursor(nextCursor) : null,
    pageNo,
  );
  const filtering = Boolean(
    (filters.status && filters.status !== "open") ||
      (filters.compliance && filters.compliance !== "all") ||
      filters.state ||
      filters.industry_key ||
      filters.owner ||
      (filters.synthetic && filters.synthetic !== "all"),
  );
  return { nextHref, filtering };
}
