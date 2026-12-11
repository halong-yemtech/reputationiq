import type { Capability, DataUse } from "./types";

/**
 * Capability registry: interface method, cost category and label for each
 * capability. Cost categories mirror private.capability_cost_category()
 * (tests/db/parity.test.ts).
 */
export interface CapabilityInfo {
  method: string;
  label: string;
  description: string;
  costCategory: string | null;
}

export const CAPABILITY_INFO: Record<Capability, CapabilityInfo> = {
  search_businesses: {
    method: "searchBusinesses",
    label: "Search businesses",
    description: "Find businesses by location, industry and keyword (paged).",
    costCategory: "discovery_api",
  },
  get_business_details: {
    method: "getBusinessDetails",
    label: "Business details",
    description: "Full listing: legal name, ABN, contact points, rating and locations.",
    costCategory: "business_details_api",
  },
  get_business_locations: {
    method: "getBusinessLocations",
    label: "Locations",
    description: "All locations of a business.",
    costCategory: "business_details_api",
  },
  get_business_contacts: {
    method: "getBusinessContacts",
    label: "Contacts",
    description: "Published contact points. Never treated as consent.",
    costCategory: "contact_data_api",
  },
  get_business_reviews: {
    method: "getBusinessReviews",
    label: "Reviews",
    description: "Review content (paged), where the licence permits.",
    costCategory: "review_retrieval_api",
  },
  get_review_status: {
    method: "getReviewStatus",
    label: "Review status",
    description: "Whether the provider still returns a review. Not proof of removal.",
    costCategory: "review_monitoring_api",
  },
  get_business_rating: {
    method: "getBusinessRating",
    label: "Rating",
    description: "Current average rating.",
    costCategory: "business_details_api",
  },
  get_review_count: {
    method: "getReviewCount",
    label: "Review count",
    description: "Current number of reviews.",
    costCategory: "business_details_api",
  },
  refresh_business: {
    method: "refreshBusiness",
    label: "Refresh",
    description: "Re-fetch a business the provider already returned.",
    costCategory: "business_details_api",
  },
  get_provider_usage: {
    method: "getProviderUsage",
    label: "Usage",
    description: "Quota reported by the provider.",
    costCategory: null,
  },
  get_provider_health: {
    method: "getProviderHealth",
    label: "Health",
    description: "Provider availability check.",
    costCategory: null,
  },
};

export const DATA_USE_LABELS: Record<DataUse, string> = {
  discovery: "Discovery",
  display: "Display to staff",
  analysis: "Analysis",
  monitoring: "Monitoring",
  outreach: "Outreach",
  ml_training: "Model training",
};

export function capabilityCostCategory(capability: Capability): string | null {
  return CAPABILITY_INFO[capability].costCategory;
}
