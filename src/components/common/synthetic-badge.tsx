import { FlaskConicalIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/** Marks simulated records (specification section 39): synthetic data is always labelled. */
export function SyntheticBadge({ synthetic = true }: { synthetic?: boolean }) {
  if (!synthetic) return null;
  return (
    <Badge variant="outline" className="h-5 shrink-0 gap-1 border-info/30 px-1.5 text-[11px] font-normal text-info">
      <FlaskConicalIcon aria-hidden />
      Synthetic
    </Badge>
  );
}
