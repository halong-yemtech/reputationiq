import { loadListStatistics } from "@/components/common/list-statistics";
import { ColumnFilter, type ColumnFilterGroup } from "@/components/common/table-header-controls";
import { BUSINESS_STAGES, statBuckets } from "@/lib/data/queries";
import { PHASES, STAGE_META } from "./stage-badge";

/*
 * The Stage column's filter: every stage under its phase heading, with its
 * colour dot and how many businesses (under the other filters) are at it.
 * The counts come from the statistics call the page already makes, so the
 * menu costs nothing extra unless a stage is chosen.
 */

export function stageGroup(counts?: Map<string, number>): ColumnFilterGroup {
  return {
    param: "stage",
    label: "Stage",
    allLabel: "Any stage",
    options: BUSINESS_STAGES.map((stage) => {
      const meta = STAGE_META[stage];
      const count = counts?.get(stage);
      return {
        value: stage,
        label: meta.label,
        color: PHASES[meta.phase].color,
        section: PHASES[meta.phase].label,
        hint: counts ? (count ?? 0).toLocaleString("en-AU") : undefined,
      };
    }),
  };
}

/** The filter without counts, while they load or when statistics are unavailable. */
export function StageFilterFallback({ text }: { text?: string }) {
  return <ColumnFilter label="Stage" text={text} showValue groups={[stageGroup()]} />;
}

export async function StageFilter({
  orgId,
  filters,
  text,
}: {
  orgId: string;
  /** The list's statistics filters; the stage itself is left out so every stage shows its count. */
  filters: Record<string, unknown>;
  text?: string;
}) {
  let counts: Map<string, number> | undefined;
  try {
    const stats = await loadListStatistics("businesses", orgId, { ...filters, stage: undefined });
    counts = new Map(statBuckets(stats, "by_stage").map((b) => [b.key, b.count]));
  } catch {
    counts = undefined;
  }
  return <ColumnFilter label="Stage" text={text} showValue groups={[stageGroup(counts)]} />;
}
