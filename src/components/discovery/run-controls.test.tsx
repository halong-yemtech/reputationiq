import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunRow } from "@/lib/data/queries";
import { RunControls } from "./run-controls";

const controlDiscoveryRun = vi.fn();
vi.mock("@/server/actions/discovery", () => ({ controlDiscoveryRun: (input: unknown) => controlDiscoveryRun(input) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const run = (over: Partial<RunRow>): RunRow =>
  ({
    id: "00000000-0000-4000-8000-000000000009",
    run_number: 4,
    status: "running",
    pause_reason: null,
    budget_micros: 5_000_000,
    cost_micros: 5_000_000,
    ...over,
  }) as RunRow;

describe("RunControls", () => {
  beforeEach(() => {
    controlDiscoveryRun.mockReset();
    controlDiscoveryRun.mockResolvedValue({ ok: true, data: null });
  });

  it("offers only the actions the run's state allows", () => {
    const { rerender } = render(<RunControls run={run({ status: "running" })} />);
    expect(screen.getByRole("button", { name: /pause/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /resume/i })).toBeNull();
    rerender(<RunControls run={run({ status: "completed" })} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("cancelling needs a reason", async () => {
    render(<RunControls run={run({ status: "running" })} />);
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^cancel run$/i }));
    });
    expect(controlDiscoveryRun).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Wrong region chosen" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^cancel run$/i }));
    });
    await waitFor(() =>
      expect(controlDiscoveryRun).toHaveBeenCalledWith({
        runId: "00000000-0000-4000-8000-000000000009",
        action: "cancel",
        reason: "Wrong region chosen",
      }),
    );
  });

  it("explains a budget pause and sends any additional budget as entered", async () => {
    render(<RunControls run={run({ status: "paused", pause_reason: "budget_exhausted" })} />);
    fireEvent.click(screen.getByRole("button", { name: /resume/i }));
    expect(await screen.findByText(/budgets are never raised automatically/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/additional budget/i), { target: { value: "abc" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /resume run/i }));
    });
    expect(controlDiscoveryRun).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/additional budget/i), { target: { value: "2.50" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /resume run/i }));
    });
    await waitFor(() =>
      expect(controlDiscoveryRun).toHaveBeenCalledWith(
        expect.objectContaining({ action: "resume", additionalBudgetAud: "2.50" }),
      ),
    );
  });
});
