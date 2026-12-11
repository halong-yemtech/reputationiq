import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpportunityActions } from "./opportunity-actions";

const actions = {
  qualifyOpportunity: vi.fn(),
  disqualifyOpportunity: vi.fn(),
  reopenOpportunity: vi.fn(),
  requestOpportunityRescore: vi.fn(),
};
vi.mock("@/server/actions/opportunities", () => ({
  qualifyOpportunity: (i: unknown) => actions.qualifyOpportunity(i),
  disqualifyOpportunity: (i: unknown) => actions.disqualifyOpportunity(i),
  reopenOpportunity: (i: unknown) => actions.reopenOpportunity(i),
  requestOpportunityRescore: (i: unknown) => actions.requestOpportunityRescore(i),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const ID = "00000000-0000-4000-8000-000000000004";

describe("OpportunityActions", () => {
  beforeEach(() => {
    for (const fn of Object.values(actions)) {
      fn.mockReset();
      fn.mockResolvedValue({ ok: true, data: null });
    }
  });

  it("does not offer qualification until compliance is eligible, whatever the score", () => {
    const { rerender } = render(
      <OpportunityActions opportunityId={ID} status="assessed" complianceStatus="needs_review" businessActive />,
    );
    const qualify = screen.getByRole("button", { name: /qualify as lead/i });
    expect((qualify as HTMLButtonElement).disabled).toBe(true);
    expect(qualify.getAttribute("title")).toMatch(/must confirm/i);
    rerender(<OpportunityActions opportunityId={ID} status="assessed" complianceStatus="eligible" businessActive />);
    expect((screen.getByRole("button", { name: /qualify as lead/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("qualifies with an optional note", async () => {
    render(<OpportunityActions opportunityId={ID} status="assessed" complianceStatus="eligible" businessActive />);
    fireEvent.click(screen.getByRole("button", { name: /qualify as lead/i }));
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^qualify$/i }));
    });
    await waitFor(() => expect(actions.qualifyOpportunity).toHaveBeenCalledWith({ opportunityId: ID, note: undefined }));
  });

  it("disqualifying needs a reason code and an explanation", async () => {
    render(<OpportunityActions opportunityId={ID} status="assessed" complianceStatus="needs_review" businessActive />);
    fireEvent.click(screen.getByRole("button", { name: /^disqualify$/i }));
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^disqualify$/i }));
    });
    expect(actions.disqualifyOpportunity).not.toHaveBeenCalled();
    expect(await screen.findByText(/^choose a reason\.$/i)).toBeTruthy();
    expect(screen.getByLabelText(/explanation/i).getAttribute("aria-invalid")).toBe("true");
  });

  it("offers reopening only for a disqualified opportunity of an active business", () => {
    const { rerender } = render(
      <OpportunityActions opportunityId={ID} status="disqualified" complianceStatus="ineligible" businessActive />,
    );
    expect(screen.getByRole("button", { name: /reopen/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /disqualify/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /rescore/i })).toBeNull();
    rerender(<OpportunityActions opportunityId={ID} status="disqualified" complianceStatus="ineligible" businessActive={false} />);
    expect(screen.queryByRole("button", { name: /reopen/i })).toBeNull();
  });
});
