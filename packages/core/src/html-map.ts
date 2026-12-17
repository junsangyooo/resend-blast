/**
 * The preheader (hidden inbox-preview text) of HTML emails: find it and edit it in place (client-safe, pure).
 * Parses with parse5 (spec-compliant, with source offsets); the rest of the source is never reformatted.
 */
import { parseFragment } from "parse5";

/** Escape plain text for insertion into HTML source (keeps NBSP visible as &nbsp;). */
function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ /g, "&nbsp;");
}

// ── preheader (hidden inbox-preview text) in HTML emails ─────────────────────────────

const PREHEADER_STYLE = "display:none; max-height:0; overflow:hidden; font-size:1px; line-height:1px; color:#f5f5f5;";
const INVISIBLE = /[​-‍⁠﻿͏­ ]/g;

/** Spacer sequences put after preheader text to keep the body from leaking into the inbox preview. */
const SPACER_START = /(&zwnj;|&#8204;|&#x200c;|\u200c|&#847;|&#x34f;|\u034f|&shy;|&#173;|\u00ad|(&nbsp;|&#160;|\u00a0)\s*(&zwnj;|&#8204;|\u200c))/i;

/**
 * The preheader of an HTML email = the first display:none element, before any visible text, that has text.
 * Only its visible text is edited (start..end); trailing spacer characters and other children are kept.
 */
export function findPreheader(src: string): { start: number; end: number; text: string } | null {
  const root = parseFragment(src, { sourceCodeLocationInfo: true }) as unknown as any;
  let found: { start: number; end: number; text: string } | null = null;
  let visibleSeen = false;
  const firstText = (n: any): any => {
    for (const c of n.childNodes ?? []) {
      if (c.nodeName === "#text" && String(c.value ?? "").replace(INVISIBLE, "").trim() && c.sourceCodeLocation) return c;
      const d = c.tagName ? firstText(c) : null;
      if (d) return d;
    }
    return null;
  };
  const visit = (n: any): void => {
    if (found || visibleSeen) return;
    if (n.nodeName === "#text") {
      if (String(n.value ?? "").replace(INVISIBLE, "").trim()) visibleSeen = true;
      return;
    }
    if (n.tagName === "style" || n.tagName === "script" || n.tagName === "title") return;
    const style = (n.attrs ?? []).find((a: any) => a.name === "style")?.value ?? "";
    if (n.tagName && /display\s*:\s*none/i.test(style)) {
      const t = firstText(n);
      if (!t) return; // hidden but textless (e.g. a tracking pixel) — not a preheader, not visible text either
      const loc = t.sourceCodeLocation;
      const raw = src.slice(loc.startOffset, loc.endOffset);
      const lead = raw.length - raw.trimStart().length;
      const sp = raw.search(SPACER_START);
      // The edit range runs up to the spacers (trailing whitespace included), so a typed trailing space is replaced, not duplicated.
      const end = loc.startOffset + Math.max(lead, sp === -1 ? raw.length : sp);
      found = { start: loc.startOffset + lead, end, text: decode(src.slice(loc.startOffset + lead, end)) };
      return;
    }
    for (const c of n.childNodes ?? []) visit(c);
  };
  for (const c of root.childNodes ?? []) visit(c);
  return found;
}

function decode(s: string): string {
  const frag = parseFragment(`<b>${s}</b>`) as unknown as any;
  const b = frag.childNodes?.[0];
  return (b?.childNodes ?? []).map((c: any) => c.value ?? "").join("").replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();
}

/** Set the preheader text: replace only its visible text in place, or insert a hidden element at the very top. */
export function setPreheader(src: string, text: string): string {
  // Keep the text as typed (spaces included) — trimming on every keystroke would eat the space being typed.
  const cur = findPreheader(src);
  if (cur) return src.slice(0, cur.start) + escapeText(text) + src.slice(cur.end);
  if (!text.trim()) return src;
  return `<div style="${PREHEADER_STYLE}">${escapeText(text)}</div>\n` + src;
}
