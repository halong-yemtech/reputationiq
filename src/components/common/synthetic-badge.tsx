import { StatusBadge } from "./status-badge";

/** Marks simulated records (specification section 39): synthetic data is always labelled. */
export function SyntheticBadge({ synthetic = true }: { synthetic?: boolean }) {
  if (!synthetic) return null;
  return (
    <StatusBadge tone="info" className="shrink-0">
      Synthetic
    </StatusBadge>
  );
}
