import type { DISQUALIFICATION_CODES } from "@/lib/validation/schemas";

/** Plain module (not "use client") so server pages can read the labels too. */
export const DISQUALIFICATION_LABELS: Record<(typeof DISQUALIFICATION_CODES)[number], string> = {
  not_a_fit: "Not a fit for the service",
  no_legitimate_cases: "No legitimate cases",
  compliance: "Compliance concern",
  duplicate: "Duplicate record",
  business_closed: "Business closed",
  other: "Other",
};
