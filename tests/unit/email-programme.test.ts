import { describe, expect, it } from "vitest";
import { exclusionReasonLabel, skipReasonLabel } from "@/lib/email/programme";
import {
  RAMP_LEVELS,
  businessDaysLabel,
  businessDaysToCeiling,
  ceilingLevel,
  hourlyBatch,
  programmeDomainHourlyLimit,
  programmeGapSeconds,
  projectCycleDays,
  rampCap,
  rampDecision,
} from "@/lib/email/ramp";
import { simulateOutcome, simulationSettingsSchema } from "@/lib/email/simulation";

const settings = (overrides: Record<string, number> = {}) =>
  simulationSettingsSchema.parse({ hard_bounce_rate: 0, soft_bounce_rate: 0, complaint_rate: 0, reply_rate: 0, ...overrides });

describe("simulated opens and clicks", () => {
  it("defaults to about 35 % opens and 6 % clicks on delivered campaign email, deterministically", () => {
    const s = simulationSettingsSchema.parse({});
    expect(s.open_rate).toBe(0.35);
    expect(s.click_rate).toBe(0.06);
    const outcomes = Array.from({ length: 4000 }, (_, i) => simulateOutcome(`message-${i}`, "campaign", s));
    const delivered = outcomes.filter((o) => o.delivery.status === "delivered");
    const opened = delivered.filter((o) => o.opened).length / delivered.length;
    const clicked = delivered.filter((o) => o.clicked).length / delivered.length;
    expect(opened).toBeGreaterThan(0.31);
    expect(opened).toBeLessThan(0.39);
    expect(clicked).toBeGreaterThan(0.045);
    expect(clicked).toBeLessThan(0.075);
    // Every click is also an open; the same key always gives the same outcome.
    expect(outcomes.every((o) => !o.clicked || o.opened)).toBe(true);
    expect(simulateOutcome("message-7", "campaign", s)).toEqual(simulateOutcome("message-7", "campaign", s));
  });

  it("never opens bounced email or email that is not campaign email", () => {
    const always = settings({ open_rate: 1, click_rate: 1 });
    expect(simulateOutcome("k", "campaign", always)).toMatchObject({ opened: true, clicked: true });
    expect(simulateOutcome("k", "reply", always)).toMatchObject({ opened: false, clicked: false });
    expect(simulateOutcome("k", "test", always)).toMatchObject({ opened: false, clicked: false });
    expect(simulateOutcome("k", "campaign", settings({ hard_bounce_rate: 1, open_rate: 1, click_rate: 1 }))).toMatchObject({
      delivery: { status: "bounced", bounce_type: "hard" },
      opened: false,
      clicked: false,
    });
    expect(simulateOutcome("k", "campaign", settings({ open_rate: 0, click_rate: 1 }))).toMatchObject({ opened: false, clicked: false });
  });

  it("keeps opens and clicks alongside complaints and replies", () => {
    const complaint = simulateOutcome("k", "campaign", settings({ complaint_rate: 1, open_rate: 1, click_rate: 0 }));
    expect(complaint).toMatchObject({ complaint: true, opened: true, clicked: false, reply: null });
    const reply = simulateOutcome("k", "campaign", settings({ reply_rate: 1, open_rate: 1, click_rate: 1 }));
    expect(reply.reply).not.toBeNull();
    expect(reply).toMatchObject({ opened: true, clicked: true });
  });
});

describe("ramp helpers", () => {
  it("has 15 levels from 50 to 2,000 a day", () => {
    expect(RAMP_LEVELS.length).toBe(15);
    expect(rampCap(1)).toBe(50);
    expect(rampCap(15)).toBe(2000);
    expect(rampCap(0)).toBe(50);
    expect(rampCap(99)).toBe(2000);
    expect(ceilingLevel(2000)).toBe(15);
    expect(ceilingLevel(100)).toBe(3);
    expect(ceilingLevel(5000)).toBe(15);
  });

  it("decides up, down and hold like the database", () => {
    const base = { level: 4, daysAtLevel: 3, sent: 500, hardBounced: 0, complained: 0, atCeiling: false };
    expect(rampDecision(base)).toEqual({ decision: "up", level: 5, reason: "healthy" });
    expect(rampDecision({ ...base, sent: 49 })).toEqual({ decision: "hold", level: 4, reason: "fewer_than_50_sent" });
    expect(rampDecision({ ...base, daysAtLevel: 2 })).toEqual({ decision: "hold", level: 4, reason: "too_soon" });
    expect(rampDecision({ ...base, atCeiling: true })).toEqual({ decision: "hold", level: 4, reason: "at_ceiling" });
    // 2 % hard bounces: not healthy enough to go up, not bad enough to go down.
    expect(rampDecision({ ...base, hardBounced: 10 })).toEqual({ decision: "hold", level: 4, reason: "between_thresholds" });
    expect(rampDecision({ ...base, hardBounced: 15 })).toEqual({ decision: "down", level: 3, reason: "unhealthy" });
    // 0.1 % complaints holds; 0.2 % goes down.
    expect(rampDecision({ ...base, sent: 1000, complained: 1 })).toEqual({ decision: "hold", level: 4, reason: "between_thresholds" });
    expect(rampDecision({ ...base, sent: 1000, complained: 2 })).toEqual({ decision: "down", level: 3, reason: "unhealthy" });
    expect(rampDecision({ ...base, level: 1, hardBounced: 50 })).toEqual({ decision: "hold", level: 1, reason: "unhealthy_at_first_level" });
    expect(rampDecision({ ...base, level: 15 })).toEqual({ decision: "hold", level: 15, reason: "at_ceiling" });
  });

  it("projects a cycle's length at the ramp", () => {
    expect(businessDaysToCeiling(2000)).toBe(42);
    expect(businessDaysToCeiling(50)).toBe(0);
    expect(projectCycleDays(0, 1, 0, 2000, null)).toBe(0);
    expect(projectCycleDays(50, 1, 0, 2000, null)).toBe(1);
    expect(projectCycleDays(151, 1, 0, 2000, null)).toBe(4);
    // 440,000 businesses: 42 business days to reach 2,000 a day, then 2,000 a day.
    expect(projectCycleDays(440_000, 1, 0, 2000, null)).toBe(42 + Math.ceil((440_000 - 26_175) / 2000));
    // A lower ceiling or an identity cap stretches it.
    expect(projectCycleDays(10_000, 1, 0, 100, null)).toBe(projectCycleDays(10_000, 1, 0, 2000, 100));
    expect(businessDaysLabel(0)).toBe("Nothing to send");
    expect(businessDaysLabel(1)).toBe("1 business day");
    expect(businessDaysLabel(30)).toBe("About 6 weeks");
    expect(businessDaysLabel(249)).toBe("About 11 months");
  });

  it("derives batches and pacing from the day's cap", () => {
    // Default window 9:00-12:00 (3 hours).
    expect(hourlyBatch(50)).toBe(17);
    expect(hourlyBatch(2000)).toBe(667);
    expect(hourlyBatch(2000, 8)).toBe(250);
    expect(programmeGapSeconds(90, 50)).toBe(90);
    expect(programmeGapSeconds(90, 2000)).toBe(5);
    expect(programmeGapSeconds(90, 2000, 8)).toBe(14);
    expect(programmeDomainHourlyLimit(20, 50)).toBe(20);
    expect(programmeDomainHourlyLimit(20, 2000)).toBe(167);
    expect(programmeDomainHourlyLimit(20, 2000, 8)).toBe(63);
  });
});

describe("programme labels", () => {
  it("reads skip and exclusion reasons as words", () => {
    expect(skipReasonLabel("no_email")).toBe("No usable email address");
    expect(skipReasonLabel("excluded:law_firm")).toBe("Excluded: law firm");
    expect(skipReasonLabel("excluded:do_not_contact")).toBe("Excluded: do not contact");
    expect(exclusionReasonLabel("enterprise")).toBe("Major enterprise");
  });
});
