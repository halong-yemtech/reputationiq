import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AutomationControl } from "@/lib/control-centre/snapshot";
import { KillSwitches } from "./kill-switches";

const setAutomationControl = vi.fn();
vi.mock("@/server/actions/automation", () => ({
  setAutomationControl: (input: unknown) => setAutomationControl(input),
}));

const ORG = "00000000-0000-4000-8000-000000000001";
const controls: AutomationControl[] = [
  {
    key: "all_automation",
    name: "All business automation",
    description: "Master switch.",
    is_paused: true,
    reason: null,
    changed_at: null,
    changed_by_name: null,
  },
  {
    key: "outbound_email",
    name: "Outbound email",
    description: "Customer-facing email.",
    is_paused: false,
    reason: "Approved",
    changed_at: "2026-12-11T00:00:00Z",
    changed_by_name: "Alex",
  },
];

function setup(overrides: Partial<Parameters<typeof KillSwitches>[0]> = {}) {
  const onChanged = vi.fn();
  render(
    <KillSwitches organisationId={ORG} controls={controls} canPause canResume onChanged={onChanged} {...overrides} />,
  );
  return { onChanged };
}

describe("KillSwitches", () => {
  beforeEach(() => {
    setAutomationControl.mockReset();
    setAutomationControl.mockResolvedValue({ ok: true, data: null });
  });

  it("shows state as text and notes switches held by the master", () => {
    setup();
    expect(screen.getByText("Paused")).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("(held by the master switch)")).toBeTruthy();
  });

  it("will not resume without a reason of at least 5 characters", async () => {
    const { onChanged } = setup();
    fireEvent.click(screen.getByRole("button", { name: /resume/i }));
    const textarea = await screen.findByLabelText(/why is it safe to resume/i);
    fireEvent.change(textarea, { target: { value: "ok" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^resume$/i }));
    });
    expect(await screen.findByText(/at least 5 characters/i)).toBeTruthy();
    expect(setAutomationControl).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: "Templates approved by compliance" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^resume$/i }));
    });
    await waitFor(() =>
      expect(setAutomationControl).toHaveBeenCalledWith({
        organisationId: ORG,
        controlKey: "all_automation",
        paused: false,
        reason: "Templates approved by compliance",
      }),
    );
    expect(onChanged).toHaveBeenCalled();
  });

  it("pauses without requiring a reason", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /^pause$/i }));
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: /pause now/i }));
    });
    await waitFor(() =>
      expect(setAutomationControl).toHaveBeenCalledWith(
        expect.objectContaining({ controlKey: "outbound_email", paused: true }),
      ),
    );
  });

  it("shows the server's error in the dialog", async () => {
    setAutomationControl.mockResolvedValue({ ok: false, error: "Permission automation.resume is required for this action." });
    setup();
    fireEvent.click(screen.getByRole("button", { name: /resume/i }));
    fireEvent.change(await screen.findByLabelText(/why is it safe to resume/i), { target: { value: "Looks fine now" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^resume$/i }));
    });
    expect(await screen.findByText(/automation\.resume is required/)).toBeTruthy();
  });

  it("disables actions the member is not permitted to take", () => {
    setup({ canPause: false, canResume: false });
    expect((screen.getByRole("button", { name: /resume/i }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /^pause$/i }) as HTMLButtonElement).disabled).toBe(true);
  });
});
