import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { JobRow } from "@/lib/data/queries";
import { RecentJobsTable } from "./recent-jobs-table";

function job(id: number, handler: string, status: string, created: string): JobRow {
  return {
    id: `00000000-0000-4000-8000-00000000000${id}`,
    handler_key: handler,
    queue_name: "jobs_default",
    status,
    attempts: 1,
    max_attempts: 3,
    run_after: created,
    waiting_reason: status === "deferred" ? "paused:outbound_email" : null,
    last_error: null,
    last_error_class: null,
    is_synthetic: true,
    created_at: created,
    completed_at: null,
    correlation_id: "00000000-0000-4000-8000-0000000000aa",
  };
}

describe("RecentJobsTable", () => {
  it("renders jobs with readable status and sorts by handler", () => {
    render(
      <RecentJobsTable
        rows={[
          job(1, "system.self_test", "succeeded", "2026-12-11T00:00:02Z"),
          job(2, "email.send", "deferred", "2026-12-11T00:00:01Z"),
        ]}
      />,
    );
    expect(screen.getByText("Deferred")).toBeTruthy();
    expect(screen.getByText("paused:outbound_email")).toBeTruthy();

    const handlers = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((r) => within(r).getAllByRole("cell")[0]!.textContent);
    expect(handlers()[0]).toMatch(/system\.self_test/);
    fireEvent.click(screen.getByRole("button", { name: /handler/i }));
    expect(handlers()[0]).toMatch(/email\.send/);
  });

  it("explains how to create a job when empty", () => {
    render(<RecentJobsTable rows={[]} />);
    expect(screen.getByText(/run a self-test/i)).toBeTruthy();
  });
});
