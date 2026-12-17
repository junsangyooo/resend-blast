import { describe, expect, it } from "vitest";
import { timingSafeEqual } from "./timing-safe";

describe("timingSafeEqual", () => {
  it("is true only for the same string", () => {
    expect(timingSafeEqual("abc.DEF-_", "abc.DEF-_")).toBe(true);
    expect(timingSafeEqual("", "")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
    expect(timingSafeEqual("한글", "한굴")).toBe(false);
  });
});
