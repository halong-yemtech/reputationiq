import { describe, expect, it } from "vitest";
import { NAVIGATION, sectionForPath, visibleNavigation } from "@/components/app-shell/navigation";
import { datasetLabel } from "@/components/reviews/review-intelligence-card";
import { decodeAssessmentCursor, decodeOpportunityCursor, encodeOpportunityCursor } from "@/lib/data/queries";
import { DEFAULT_SCORING_CONFIG } from "@/lib/intelligence/scoring";
import { audToCents, centsToAudInput, formatAudCents } from "@/lib/money";
import {
  disqualifyOpportunitySchema,
  opportunityFiltersSchema,
  requestReviewAnalysisBulkSchema,
  scoringModelSchema,
  updateLeadSchema,
  verifyAssessmentSchema,
} from "@/lib/validation/schemas";

const ID = "00000000-0000-4000-8000-000000000001";
const ORG = "00000000-0000-4000-8000-000000000002";

describe("money (AUD cents)", () => {
  it("parses dollars to integer cents without floating point", () => {
    expect(audToCents("250")).toBe(25_000);
    expect(audToCents("$250.5")).toBe(25_050);
    expect(audToCents("0.07")).toBe(7);
    expect(audToCents("19.99")).toBe(1_999);
    expect(audToCents("1.005")).toBeNull(); // no fractions of a cent
    expect(audToCents("-1")).toBeNull();
    expect(audToCents("abc")).toBeNull();
  });

  it("formats and round-trips cents", () => {
    expect(formatAudCents(25_000)).toBe("$250.00");
    expect(formatAudCents(123_456_789)).toBe("$1,234,567.89");
    expect(formatAudCents(-5)).toBe("-$0.05");
    expect(formatAudCents(null)).toBe("—");
    for (const cents of [0, 7, 1_999, 25_050, 25_000]) expect(audToCents(centsToAudInput(cents))).toBe(cents);
  });
});

describe("Phase 3 input schemas", () => {
  it("a correction needs a classification and an explanation; a confirmation does not", () => {
    expect(verifyAssessmentSchema.safeParse({ assessmentId: ID, decision: "confirm" }).success).toBe(true);
    expect(verifyAssessmentSchema.safeParse({ assessmentId: ID, decision: "correct", note: "Long enough note" }).success).toBe(false);
    expect(
      verifyAssessmentSchema.safeParse({ assessmentId: ID, decision: "correct", classification: "harassment", note: "short" })
        .success,
    ).toBe(false);
    expect(
      verifyAssessmentSchema.safeParse({
        assessmentId: ID,
        decision: "correct",
        classification: "genuine_customer_complaint",
        note: "A genuine experience",
      }).success,
    ).toBe(true);
    expect(
      verifyAssessmentSchema.safeParse({ assessmentId: ID, decision: "correct", classification: "fake", note: "Long enough note" })
        .success,
    ).toBe(false);
  });

  it("disqualification needs a known code and a real explanation", () => {
    expect(disqualifyOpportunitySchema.safeParse({ opportunityId: ID, code: "not_a_fit", reason: "Not our market." }).success).toBe(true);
    expect(disqualifyOpportunitySchema.safeParse({ opportunityId: ID, code: "cheap", reason: "Not our market." }).success).toBe(false);
    expect(disqualifyOpportunitySchema.safeParse({ opportunityId: ID, code: "other", reason: "short" }).success).toBe(false);
  });

  it("lead updates accept clearing fields and reject bad dates", () => {
    expect(updateLeadSchema.safeParse({ opportunityId: ID, ownerId: null, nextAction: "", nextActionDueAt: "" }).success).toBe(true);
    expect(
      updateLeadSchema.safeParse({ opportunityId: ID, ownerId: ORG, nextAction: "Call", nextActionDueAt: "2026-12-14T09:00:00Z" })
        .success,
    ).toBe(true);
    expect(updateLeadSchema.safeParse({ opportunityId: ID, ownerId: null, nextAction: "", nextActionDueAt: "soon" }).success).toBe(false);
    expect(updateLeadSchema.safeParse({ opportunityId: ID, ownerId: null, nextAction: "x".repeat(301), nextActionDueAt: "" }).success).toBe(
      false,
    );
  });

  it("bulk analysis is capped and its filters are checked", () => {
    const base = { organisationId: ORG, minReviews: "1", onlyUnanalysed: true, limit: "50" };
    expect(requestReviewAnalysisBulkSchema.safeParse(base).success).toBe(true);
    expect(requestReviewAnalysisBulkSchema.safeParse({ ...base, limit: "201" }).success).toBe(false);
    expect(requestReviewAnalysisBulkSchema.safeParse({ ...base, state: "XX" }).success).toBe(false);
    expect(requestReviewAnalysisBulkSchema.safeParse({ ...base, minReviews: "-1" }).success).toBe(false);
  });

  it("scoring models are validated with the shared config schema", () => {
    expect(scoringModelSchema.safeParse({ organisationId: ORG, name: "Model", config: DEFAULT_SCORING_CONFIG }).success).toBe(true);
    expect(scoringModelSchema.safeParse({ organisationId: ORG, name: "M", config: DEFAULT_SCORING_CONFIG }).success).toBe(false);
    const fractional = { ...DEFAULT_SCORING_CONFIG, economics: { ...DEFAULT_SCORING_CONFIG.economics, price_per_case_cents: 1.5 } };
    expect(scoringModelSchema.safeParse({ organisationId: ORG, name: "Model", config: fractional }).success).toBe(false);
  });

  it("unknown URL filters are dropped, not passed to the database", () => {
    expect(opportunityFiltersSchema.parse({ sort: "profit", status: "open", owner: "someone", state: "NSW" })).toEqual({
      sort: undefined,
      status: "open",
      owner: undefined,
      state: "NSW",
    });
  });
});

describe("keyset cursors", () => {
  it("round-trip opportunity cursors and reject malformed ones", () => {
    const cursor = { k: -1765000000.5, id: ID };
    expect(decodeOpportunityCursor(encodeOpportunityCursor(cursor))).toEqual(cursor);
    expect(decodeOpportunityCursor(`abc|${ID}`)).toBeUndefined();
    expect(decodeOpportunityCursor("12|nope")).toBeUndefined();
    expect(decodeOpportunityCursor(undefined)).toBeUndefined();
  });

  it("reject assessment cursors without a valid time", () => {
    expect(decodeAssessmentCursor(`2026-12-11T00:00:00Z|${ID}`)).toEqual({ assessed_at: "2026-12-11T00:00:00Z", id: ID });
    expect(decodeAssessmentCursor(`yesterday|${ID}`)).toBeUndefined();
  });
});

describe("review dataset labels", () => {
  it("never present a sample as the whole listing", () => {
    expect(datasetLabel({ dataset: "complete", retrieved_count: 12, reported_review_count: 12 })).toBe("All 12 reviews");
    expect(datasetLabel({ dataset: "sample", retrieved_count: 40, reported_review_count: 180 })).toBe(
      "Sample: 40 of 180 listed reviews",
    );
    expect(datasetLabel({ dataset: "sample", retrieved_count: 40, reported_review_count: null })).toBe("Sample of 40 reviews");
    expect(datasetLabel({ dataset: "none", retrieved_count: 0, reported_review_count: null })).toBe("No reviews retrieved");
  });
});

describe("Phase 3 navigation", () => {
  it("links the review, opportunity, lead and probability pages behind their permissions", () => {
    const items = new Map(NAVIGATION.flatMap((g) => g.items).map((i) => [i.title, i]));
    expect(items.get("Review Assessments")).toMatchObject({ href: "/reviews/assessments", permission: "reviews.read" });
    expect(items.get("Review Analysis Queue")).toMatchObject({ href: "/reviews/queue", permission: "reviews.read" });
    expect(items.get("Potential Opportunities")).toMatchObject({ href: "/opportunities", permission: "opportunities.read" });
    expect(items.get("Leads")).toMatchObject({ href: "/leads", permission: "opportunities.read" });
    expect(items.get("Probability Models")).toMatchObject({ href: "/analytics/probabilities", permission: "analytics.read" });
  });

  it("keeps nested pages in their section", () => {
    const groups = visibleNavigation(["reviews.read", "opportunities.read", "analytics.read"]);
    expect(sectionForPath(groups, "/opportunities/scoring")?.key).toBe("reviews");
    expect(sectionForPath(groups, "/leads")?.key).toBe("acquisition");
    expect(sectionForPath(groups, "/analytics/probabilities")?.key).toBe("analytics");
  });
});
