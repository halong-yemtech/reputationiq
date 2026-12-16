import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Board } from "./board";
import { LifecycleStepper } from "./lifecycle-stepper";
import { DistributionRows, SegmentedBar } from "./segmented-bar";
import { StageFlow } from "./stage-flow";

const SERIES = [
  { key: "a", label: "Under 3.0", color: "var(--rate-1)" },
  { key: "b", label: "4.5 and above", color: "var(--rate-4)" },
];

const ORDER_STEPS = [
  { key: "ordered", label: "Ordered", description: "The customer chose the reviews" },
  { key: "approved", label: "Approved", description: "A person checked each review" },
  { key: "reported", label: "Reported", description: "Reported to Google by hand" },
  { key: "removed", label: "Removed", description: "Google removed the review" },
  { key: "paid", label: "Paid", description: "The invoice is paid" },
] as const;

describe("visual components", () => {
  it("writes out every stage count and the ratio between neighbouring stages", () => {
    render(
      <StageFlow
        label="Pipeline stages"
        stages={[
          { key: "leads", label: "Leads", value: 200, href: "/leads" },
          { key: "deals", label: "Deals", value: 50 },
          { key: "won", label: "Won", value: 0 },
          { key: "after", label: "After", value: 3 },
        ]}
      />,
    );
    const list = screen.getByRole("list", { name: "Pipeline stages" });
    expect(within(list).getByText("200")).toBeTruthy();
    expect(within(list).getByText("25%")).toBeTruthy();
    // Nothing to compare with after an empty stage: a dash, never a division by zero.
    expect(within(list).getByTitle("Nothing at Won to compare with")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Leads/ }).getAttribute("href")).toBe("/leads");
  });

  it("links board cards to their records and counts what is not shown", () => {
    render(
      <Board
        label="Cases by stage"
        columns={[
          {
            key: "prep",
            title: "Preparation",
            count: 3,
            moreHref: "/cases",
            cards: [{ id: "1", href: "/cases/1", title: "Acme Dental", label: "Case C-1, Acme Dental" }],
          },
          { key: "empty", title: "Approval", count: 0, cards: [] },
        ]}
      />,
    );
    expect(screen.getByRole("link", { name: "Case C-1, Acme Dental" }).getAttribute("href")).toBe("/cases/1");
    expect(screen.getByRole("link", { name: /2 more/ }).getAttribute("href")).toBe("/cases");
    expect(screen.getByText("Nothing here")).toBeTruthy();
  });

  it("names the current step in words, not only by icon", () => {
    render(<LifecycleStepper label="Order progress" steps={ORDER_STEPS} index={3} state="attention" note="Waiting for Google." />);
    expect(screen.getByText("(Needs attention)")).toBeTruthy();
    expect(screen.getByText("Waiting for Google.")).toBeTruthy();
  });

  it("describes each bar for screen readers with values and shares", () => {
    render(
      <TooltipProvider>
        <SegmentedBar label="All industries" series={SERIES} values={{ a: 1, b: 3 }} />
        <DistributionRows label="By industry" series={SERIES} rows={[{ key: "x", label: "Dentists", values: { a: 0, b: 2 }, aside: "0%" }]} />
      </TooltipProvider>,
    );
    expect(screen.getByRole("img", { name: "All industries: Under 3.0 1 (25%), 4.5 and above 3 (75%); total 4" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Dentists: Under 3.0 0 \(0%\), 4.5 and above 2 \(100%\)/ })).toBeTruthy();
  });
});
