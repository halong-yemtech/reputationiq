/**
 * Data-visualisation series colours, in their fixed order (validated for
 * colour-vision deficiency; see globals.css). Plain module so server and
 * client components can both use it.
 */
export const SERIES_COLORS = [
  "var(--viz-1)",
  "var(--viz-2)",
  "var(--viz-3)",
  "var(--viz-4)",
  "var(--viz-5)",
  "var(--viz-6)",
  "var(--viz-7)",
  "var(--viz-8)",
] as const;
