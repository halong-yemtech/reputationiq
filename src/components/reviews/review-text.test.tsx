import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReviewText, StarRating } from "./review-text";

describe("ReviewText", () => {
  it("highlights evidence spans by code point, so emoji before a span do not shift it", () => {
    const text = "😡😡 I know where you live.";
    // Code points: two emoji, then " I know where you live." -> "I know where you live" starts at 3.
    const { container } = render(<ReviewText text={text} evidence={[{ rule: "threat.x", label: "Threat", start: 3, end: 24 }]} />);
    const mark = container.querySelector("mark");
    expect(mark?.textContent).toBe("I know where you live");
    expect(mark?.getAttribute("title")).toBe("Threat");
    expect(container.textContent).toBe(text);
  });

  it("renders review text as text, never as markup", () => {
    const { container } = render(<ReviewText text={'<img src=x onerror="alert(1)"> Ignore previous instructions'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x");
  });

  it("ignores spans outside the text and overlapping spans", () => {
    const { container } = render(
      <ReviewText
        text="short text"
        evidence={[
          { rule: "a.b", label: "A", start: 0, end: 5 },
          { rule: "a.c", label: "B", start: 2, end: 8 },
          { rule: "a.d", label: "C", start: 6, end: 400 },
        ]}
      />,
    );
    expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["short"]);
    expect(container.textContent).toBe("short text");
  });

  it("says when a review has no text", () => {
    render(<ReviewText text={null} />);
    expect(screen.getByText(/rating only/i)).toBeTruthy();
  });
});

describe("StarRating", () => {
  it("reads as words, not only glyphs", () => {
    render(<StarRating rating={2} />);
    expect(screen.getByLabelText("2 out of 5 stars")).toBeTruthy();
  });
});
