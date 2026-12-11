import { describe, expect, it } from "vitest";
import {
  classifyError,
  DeferJob,
  DependencyError,
  JobTimeoutError,
  PermanentError,
  RetryableError,
} from "@/lib/jobs/errors";

describe("classifyError", () => {
  it("maps the taxonomy", () => {
    expect(classifyError(new PermanentError("bad"))).toEqual({ kind: "fail", errorClass: "permanent", message: "bad" });
    expect(classifyError(new JobTimeoutError(50))).toMatchObject({ kind: "fail", errorClass: "timeout" });
    expect(classifyError(new DependencyError("down", 30))).toEqual({
      kind: "fail",
      errorClass: "dependency",
      message: "down",
      retryAfterSeconds: 30,
    });
    expect(classifyError(new RetryableError("blip"))).toMatchObject({ kind: "fail", errorClass: "retryable" });
  });

  it("treats unknown throwables as retryable", () => {
    expect(classifyError(new TypeError("x is undefined"))).toMatchObject({ errorClass: "retryable" });
    expect(classifyError("plain string")).toMatchObject({ errorClass: "retryable", message: "plain string" });
    expect(classifyError({ code: 1 })).toMatchObject({ errorClass: "retryable", message: '{"code":1}' });
  });

  it("defers without failing and clamps the delay to at least one second", () => {
    expect(classifyError(new DeferJob("rate_limited", 0.2))).toEqual({
      kind: "defer",
      reason: "rate_limited",
      delaySeconds: 1,
    });
  });

  it("truncates very long messages", () => {
    const d = classifyError(new Error("x".repeat(10_000)));
    expect(d.kind === "fail" && d.message.length).toBe(2000);
  });
});
