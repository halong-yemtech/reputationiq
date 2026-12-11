import { describe, expect, it } from "vitest";
import { formatAbn, isValidAbn, normaliseAbn } from "@/lib/identity/abn";

describe("ABN", () => {
  it("accepts the ATO's published example with or without spaces", () => {
    expect(isValidAbn("51 824 753 556")).toBe(true);
    expect(isValidAbn("51824753556")).toBe(true);
  });

  it("rejects wrong checksums, lengths and characters", () => {
    for (const bad of ["51824753557", "5182475355", "518247535566", "5182475355a", "", null, undefined]) {
      expect(isValidAbn(bad), String(bad)).toBe(false);
    }
  });

  it("detects any single-digit change to a valid ABN", () => {
    const valid = "51824753556";
    for (let i = 0; i < valid.length; i += 1) {
      for (let d = 0; d <= 9; d += 1) {
        if (String(d) === valid[i]) continue;
        const mutated = valid.slice(0, i) + d + valid.slice(i + 1);
        expect(isValidAbn(mutated), mutated).toBe(false);
      }
    }
  });

  it("normalises and formats", () => {
    expect(normaliseAbn(" 51 824\t753 556 ")).toBe("51824753556");
    expect(formatAbn("51824753556")).toBe("51 824 753 556");
    expect(formatAbn("123")).toBe("123");
  });
});
