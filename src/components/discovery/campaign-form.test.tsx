import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderConfigRow } from "@/lib/data/queries";
import { CampaignForm } from "./campaign-form";

const saveCampaign = vi.fn();
const push = vi.fn();
vi.mock("@/server/actions/discovery", () => ({ saveCampaign: (input: unknown) => saveCampaign(input) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, back: vi.fn(), refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const ORG = "00000000-0000-4000-8000-000000000001";
const PROVIDER = "00000000-0000-4000-8000-000000000002";
const provider = {
  id: PROVIDER,
  key: "mock",
  name: "Simulated provider",
  kind: "mock",
  status: "approved",
} as ProviderConfigRow;

function setup() {
  render(<CampaignForm organisationId={ORG} campaign={null} providers={[provider]} searchCostMicros={{ [PROVIDER]: 32_000 }} />);
}

describe("CampaignForm", () => {
  beforeEach(() => {
    saveCampaign.mockReset();
    push.mockReset();
  });

  it("shows the cost ceiling for the chosen segments before anything is saved", () => {
    setup();
    expect(screen.getByText(/choose states and industries/i)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("New South Wales (NSW)"));
    fireEvent.click(screen.getByLabelText("Victoria (VIC)"));
    fireEvent.click(screen.getByLabelText("Plumbing"));
    // 2 segments x 5 pages x $0.032
    expect(screen.getByText(/2 segments × 5 pages = up to 10 search requests, at most \$0\.32/)).toBeTruthy();
    expect(screen.getByText(/stops at the run budget of \$10\.00/)).toBeTruthy();
  });

  it("validates before calling the server and maps server field errors back onto the form", async () => {
    setup();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /create campaign/i }));
    });
    expect(saveCampaign).not.toHaveBeenCalled();
    expect(screen.getByText("Choose at least one state or territory.")).toBeTruthy();

    saveCampaign.mockResolvedValue({
      ok: false,
      error: "Check the highlighted fields.",
      fieldErrors: { states: ["Choose a single state when targeting a city or suburb."] },
    });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Sydney cafes" } });
    fireEvent.click(screen.getByLabelText("New South Wales (NSW)"));
    fireEvent.click(screen.getByLabelText("Cafes"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /create campaign/i }));
    });
    await waitFor(() => expect(saveCampaign).toHaveBeenCalledTimes(1));
    expect(saveCampaign.mock.calls[0]![0]).toMatchObject({
      organisationId: ORG,
      name: "Sydney cafes",
      providerConfigId: PROVIDER,
      states: ["NSW"],
      industryKeys: ["cafes"],
      runBudgetAud: "10",
    });
    expect(await screen.findByText("Choose a single state when targeting a city or suburb.")).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it("opens the new campaign after a successful save", async () => {
    saveCampaign.mockResolvedValue({ ok: true, data: "00000000-0000-4000-8000-0000000000aa" });
    setup();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Perth dentists" } });
    fireEvent.click(screen.getByLabelText("Western Australia (WA)"));
    fireEvent.click(screen.getByLabelText("Dental"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /create campaign/i }));
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/discovery/00000000-0000-4000-8000-0000000000aa"));
  });
});
