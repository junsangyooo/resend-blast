import { describe, it, expect } from "vitest";
import { findPreheader, setPreheader } from "./html-map";

describe("preheader", () => {
  const withPre = `<style>.x{}</style><div style="margin:0"><div style="display:none; max-height:0;">Quick reminder &amp; more&zwnj;&nbsp;&zwnj;&nbsp;</div><p>Hi</p></div>`;
  it("finds the leading hidden text", () => {
    expect(findPreheader(withPre)?.text).toBe("Quick reminder & more");
    expect(findPreheader(`<p>Hi</p><div style="display:none">late</div>`)).toBeNull();
  });
  it("edits in place or inserts", () => {
    const edited = setPreheader(withPre, "New <text>");
    expect(edited).toContain('<div style="display:none; max-height:0;">New &lt;text&gt;&zwnj;&nbsp;&zwnj;&nbsp;</div><p>Hi</p>');
    const inserted = setPreheader("<p>Hi</p>", "Preview");
    expect(findPreheader(inserted)?.text).toBe("Preview");
    expect(inserted.endsWith("<p>Hi</p>")).toBe(true);
    expect(setPreheader("<p>Hi</p>", "  ")).toBe("<p>Hi</p>");
    // typing keeps spaces (a trailing space must survive until the next character)
    const typed = setPreheader(withPre, "Hello ");
    expect(typed).toContain(">Hello &zwnj;");
    expect(setPreheader(typed, "Hello w")).toContain(">Hello w&zwnj;");
  });
  it("preheader edit keeps spacers and other children; skips textless hidden elements", () => {
    const src = `<div style="display:none"><img src="p.gif"></div><div style="display:none">Old text&zwnj;&nbsp;&zwnj;&nbsp;</div><p>Body</p>`;
    expect(findPreheader(src)?.text).toBe("Old text");
    const s = setPreheader(src, "New");
    expect(s).toBe(`<div style="display:none"><img src="p.gif"></div><div style="display:none">New&zwnj;&nbsp;&zwnj;&nbsp;</div><p>Body</p>`);
  });
});
