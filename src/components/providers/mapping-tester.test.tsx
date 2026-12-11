import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MappingTester } from "./mapping-tester";

const mapping = JSON.stringify({ items: "$.results[*]", provider_business_id: "$.id", name: "$.name", postcode: "$.pc" });

describe("MappingTester", () => {
  it("maps a pasted sample in the browser and reports rejected items", async () => {
    render(<MappingTester mapping={mapping} />);
    fireEvent.click(screen.getByRole("button", { name: /test mapping/i }));
    fireEvent.change(await screen.findByLabelText(/sample response/i), {
      target: { value: JSON.stringify({ results: [{ id: "1", name: "Harbour Plumbing", pc: "2088" }, { id: "2" }] }) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(screen.getByText(/1 item\(s\) mapped, 1 rejected/)).toBeTruthy();
    expect(screen.getByText("Harbour Plumbing")).toBeTruthy();
    expect(screen.getByText(/Item 2:/)).toBeTruthy();
  });

  it("explains invalid mappings and samples instead of failing", async () => {
    render(<MappingTester mapping={JSON.stringify({ secret: "$..x" })} />);
    fireEvent.click(screen.getByRole("button", { name: /test mapping/i }));
    fireEvent.change(await screen.findByLabelText(/sample response/i), { target: { value: "{}" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(screen.getByText(/"secret" is not a field that can be mapped/)).toBeTruthy();
  });
});
