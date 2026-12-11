import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HealthTiles } from "./health-tiles";

describe("HealthTiles", () => {
  it("labels levels in words, not colour alone", () => {
    render(
      <HealthTiles
        signals={[
          { key: "worker", label: "Worker", level: "critical", value: "No completed runs", detail: "Check the trigger." },
          { key: "queue", label: "Job queue", level: "ok", value: "0 ready", detail: "Nothing waiting." },
        ]}
      />,
    );
    expect(screen.getByText("Critical")).toBeTruthy();
    expect(screen.getByText("Healthy")).toBeTruthy();
    expect(screen.getByText("Check the trigger.")).toBeTruthy();
  });
});
