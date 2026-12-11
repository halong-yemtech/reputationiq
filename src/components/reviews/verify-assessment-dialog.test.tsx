import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VerifyAssessmentDialog, type VerifiableAssessment } from "./verify-assessment-dialog";

const verifyAssessment = vi.fn();
vi.mock("@/server/actions/reviews", () => ({ verifyAssessment: (input: unknown) => verifyAssessment(input) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const ID = "00000000-0000-4000-8000-000000000003";
const assessment = (over: Partial<VerifiableAssessment> = {}): VerifiableAssessment => ({
  id: ID,
  classification: "threatening_content",
  verification_status: "unverified",
  reasons: ["Threatening language in the review text."],
  evidence: [],
  rating: 1,
  text: "[Synthetic review] I know where you live.",
  ...over,
});

describe("VerifyAssessmentDialog", () => {
  beforeEach(() => {
    verifyAssessment.mockReset();
    verifyAssessment.mockResolvedValue({ ok: true, data: null });
  });

  it("confirms the assessor's classification without a note", async () => {
    render(<VerifyAssessmentDialog assessment={assessment()} />);
    fireEvent.click(screen.getByRole("button", { name: /verify/i }));
    expect(await screen.findByText(/never grounds for a dispute on its own/i)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^confirm$/i }));
    });
    await waitFor(() =>
      expect(verifyAssessment).toHaveBeenCalledWith(expect.objectContaining({ assessmentId: ID, decision: "confirm" })),
    );
  });

  it("an already verified assessment can only be corrected, with a classification and an explanation", async () => {
    render(<VerifyAssessmentDialog assessment={assessment({ verification_status: "confirmed" })} />);
    fireEvent.click(screen.getByRole("button", { name: /correct/i }));
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: /save correction/i }));
    });
    expect(verifyAssessment).not.toHaveBeenCalled();
    expect(await screen.findByText(/choose the correct classification/i)).toBeTruthy();
    expect(screen.getByLabelText(/^note$/i).getAttribute("aria-invalid")).toBe("true");
  });

  it("shows the server's message when the database refuses", async () => {
    verifyAssessment.mockResolvedValue({ ok: false, error: "This assessment was already verified." });
    render(<VerifyAssessmentDialog assessment={assessment()} />);
    fireEvent.click(screen.getByRole("button", { name: /verify/i }));
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^confirm$/i }));
    });
    expect(await screen.findByText("This assessment was already verified.")).toBeTruthy();
  });
});
