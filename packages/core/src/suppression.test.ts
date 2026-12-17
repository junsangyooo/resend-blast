import { describe, it, expect } from "vitest";
import { canSelfResubscribe, normalizeSuppressionEmail } from "./suppression";

describe("suppression rules", () => {
  it("keys the list by the trimmed lowercase address", () => {
    expect(normalizeSuppressionEmail(" A@Example.COM ")).toBe("a@example.com");
  });

  it("self-resubscribe only for unsubscribe/manual", () => {
    expect(canSelfResubscribe("unsubscribe")).toBe(true);
    expect(canSelfResubscribe("manual")).toBe(true);
    expect(canSelfResubscribe("bounce")).toBe(false);
    expect(canSelfResubscribe("complaint")).toBe(false);
  });
});
