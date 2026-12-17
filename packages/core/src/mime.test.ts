import { describe, it, expect } from "vitest";
import {
  buildMime, composeBodies, encodeHeaderText, formatAddress, forwardBlock, forwardSubject,
  quoteBlock, replyRecipients, replySubject, signatureBlock, textToHtml,
} from "./mime";
import { base64Size, base64ToBytes, bytesToBase64, isBase64 } from "./base64";

const ours = (a: string) => a.endsWith("@example.com");

/** Decode one base64 body part of a built message (test helper; the Worker never parses bodies). */
function partBody(raw: string, contentType: string): string {
  const at = raw.indexOf(`Content-Type: ${contentType}`);
  const body = raw.slice(raw.indexOf("\r\n\r\n", at) + 4, raw.indexOf("\r\n--", at));
  return new TextDecoder().decode(base64ToBytes(body.replace(/\r\n/g, "")));
}

describe("subjects", () => {
  it("prefixes once", () => {
    expect(replySubject("Order 123")).toBe("Re: Order 123");
    expect(replySubject("RE: Order 123")).toBe("RE: Order 123");
    expect(replySubject("")).toBe("Re:");
    expect(forwardSubject("Order")).toBe("Fwd: Order");
    expect(forwardSubject("FW: Order")).toBe("FW: Order");
    expect(forwardSubject("fwd:Order")).toBe("fwd:Order");
  });
});

describe("replyRecipients", () => {
  const original = { from: "Kim@Name.example", to: ["help@example.com", "lee@name.example"], cc: ["park@name.example", "kim@name.example", "sales@example.com"] };
  it("answers the sender only", () => {
    expect(replyRecipients(original, ours, false)).toEqual({ to: ["kim@name.example"], cc: [] });
  });
  it("answers everyone without our addresses or duplicates", () => {
    expect(replyRecipients(original, ours, true)).toEqual({ to: ["kim@name.example", "lee@name.example"], cc: ["park@name.example"] });
  });
  it("follows up on mail we sent: to its recipients", () => {
    expect(replyRecipients({ from: "help@example.com", to: ["kim@name.example"], cc: [] }, ours, false)).toEqual({ to: ["kim@name.example"], cc: [] });
    expect(replyRecipients({ from: "help@example.com", to: ["kim@name.example"], cc: [], direction: "out" }, ours, false)).toEqual({ to: ["kim@name.example"], cc: [] });
  });
  it("answers the Reply-To address instead of the sender", () => {
    const form = { from: "sender-rt@name.example", replyTo: ["Real-Person@name.example"], to: ["help@example.com"], cc: ["park@name.example"], direction: "in" as const, ourAddress: "help@example.com" };
    expect(replyRecipients(form, ours, false)).toEqual({ to: ["real-person@name.example"], cc: [] });
    expect(replyRecipients(form, ours, true)).toEqual({ to: ["real-person@name.example"], cc: ["park@name.example"] });
  });
  it("answers mail received from another of our own domains (direction in)", () => {
    const own = { from: "x@example.com", to: ["help@example.com", "lee@name.example"], cc: [], direction: "in" as const, ourAddress: "help@example.com" };
    expect(replyRecipients(own, ours, false)).toEqual({ to: ["x@example.com"], cc: [] });
    expect(replyRecipients(own, ours, true)).toEqual({ to: ["x@example.com", "lee@name.example"], cc: [] });
  });
});

describe("textToHtml", () => {
  it("escapes, links bare URLs without trailing punctuation, keeps line breaks", () => {
    expect(textToHtml("a < b & c\nsee https://example.com/x?a=1&b=2.")).toBe(
      'a &lt; b &amp; c<br>\nsee <a href="https://example.com/x?a=1&amp;b=2">https://example.com/x?a=1&amp;b=2</a>.',
    );
    expect(textToHtml("(https://example.com/wiki/A_(b))")).toBe('(<a href="https://example.com/wiki/A_(b)">https://example.com/wiki/A_(b)</a>)');
    expect(textToHtml('<script>"x"</script>')).toBe("&lt;script&gt;&quot;x&quot;&lt;/script&gt;");
  });
});

describe("blocks", () => {
  it("signature: delimiter in text, logo in HTML", () => {
    const b = signatureBlock({ text: "Kim\nhttps://example.com", logoUrl: 'https://example.com/l.png?"x' });
    expect(b.text).toBe("-- \nKim\nhttps://example.com");
    expect(b.html).toContain('<img src="https://example.com/l.png?&quot;x"');
    expect(b.html).toContain('<a href="https://example.com">');
  });

  it("quote: attribution in the workspace language and zone, > prefixes", () => {
    const q = quoteBlock({ lang: "en", timeZone: "Asia/Seoul", date: "2026-12-16T01:42:00.000Z", from: { address: "kim@name.example", name: "Kim" }, text: "Hello\n\nBye\n" });
    expect(q.text).toBe("On Dec 16, 2026, 10:42 AM, Kim <kim@name.example> wrote:\n> Hello\n>\n> Bye");
    expect(q.html).toContain("<blockquote");
    const ko = quoteBlock({ lang: "ko", timeZone: "Not/AZone", date: "2026-12-16T01:42:00.000Z", from: { address: "kim@name.example" }, text: "x" });
    expect(ko.text.split("\n")[0]).toMatch(/^2026\. 12\. 16\. .*1:42, kim@name\.example님이 작성:$/);
  });

  it("forward: header summary, text below when given", () => {
    const f = forwardBlock({
      lang: "en", timeZone: "UTC", date: "2026-12-16T01:42:00.000Z", from: { address: "kim@name.example", name: null },
      subject: "Plan", to: ["help@example.com"], cc: [], text: "Body",
    });
    expect(f.text).toBe("---------- Forwarded message ---------\nFrom: kim@name.example\nDate: Dec 16, 2026, 1:42 AM\nSubject: Plan\nTo: help@example.com\n\nBody");
    expect(f.html).toContain("Subject: Plan");
  });

  it("composeBodies: text, then blocks; ready HTML keeps its document", () => {
    const sig = signatureBlock({ text: "Kim", logoUrl: null });
    const plain = composeBodies({ text: "Hi\n", html: null, blocks: [sig] });
    expect(plain.text).toBe("Hi\n\n-- \nKim");
    expect(plain.html).toMatch(/^<!DOCTYPE html>.*<div>Hi<br>\n<\/div>.*data-eb="signature".*<\/body><\/html>$/s);
    const ready = composeBodies({ text: "Hi", html: "<html><body><p>Hi</p></body></html>", blocks: [sig] });
    expect(ready.html).toMatch(/<p>Hi<\/p><br>\n<div data-eb="signature">Kim<\/div>\n<\/body><\/html>$/);
    expect(composeBodies({ text: "Hi", html: "<p>Hi</p>", blocks: [] }).html).toBe("<p>Hi</p>\n");
  });
});

describe("base64", () => {
  it("sizes, validates and round-trips", () => {
    const bytes = new TextEncoder().encode("hello world!?");
    const b64 = bytesToBase64(bytes);
    expect(base64Size(b64)).toBe(bytes.length);
    expect(isBase64(b64)).toBe(true);
    expect(isBase64("abc")).toBe(false);
    expect(isBase64("ab c")).toBe(false);
    expect(base64ToBytes(b64)).toEqual(bytes);
  });
});

describe("headers", () => {
  it("encodes non-ASCII words ≤ 75 chars and quotes specials", () => {
    expect(encodeHeaderText("Plain subject")).toBe("Plain subject");
    const enc = encodeHeaderText("12월 워크숍 단체 수강 문의 — 일정과 장소, 인원 확인 부탁드립니다");
    for (const w of enc.split("\r\n ")) expect(w.length).toBeLessThanOrEqual(75);
    expect(formatAddress({ address: "a@example.com", name: "Kim, Ltd." })).toBe('"Kim, Ltd." <a@example.com>');
    expect(formatAddress({ address: "a@example.com", name: "Help Desk" })).toBe("Help Desk <a@example.com>");
    expect(formatAddress({ address: "a@example.com", name: "도움\r\n말" })).toMatch(/^=\?UTF-8\?B\?.+\?= <a@example\.com>$/);
    expect(formatAddress({ address: "a@example.com" })).toBe("a@example.com");
  });
});

describe("buildMime", () => {
  const base = {
    from: { address: "help@example.com", name: "도움" },
    to: ["kim@name.example"],
    cc: ["lee@name.example"],
    bcc: ["boss@example.org"],
    subject: "Re: 문의",
    date: new Date("2026-12-17T04:13:00.000Z"),
    inReplyTo: "<q1@name.example>",
    references: ["<q0@name.example>", "<q1@name.example>"],
    text: "안녕하세요\n감사합니다",
    html: "<p>안녕하세요</p>",
  };

  it("writes alternative parts with threading headers and CRLF line ends", () => {
    const raw = buildMime(base);
    expect(raw).toContain("To: kim@name.example\r\nCc: lee@name.example\r\nBcc: boss@example.org\r\n");
    expect(raw).toContain("Date: Thu, 17 Dec 2026 04:13:00 +0000\r\n");
    expect(raw).toContain("In-Reply-To: <q1@name.example>\r\nReferences: <q0@name.example>\r\n <q1@name.example>\r\n");
    expect(raw).not.toContain("Message-ID");
    expect(raw).toMatch(/Content-Type: multipart\/alternative; boundary="=_eb_[0-9a-f]{24}"/);
    expect(raw.replace(/\r\n/g, "")).not.toMatch(/\n/);
    expect(partBody(raw, "text/plain")).toBe("안녕하세요\r\n감사합니다");
    expect(partBody(raw, "text/html")).toBe("<p>안녕하세요</p>");
  });

  it("adds files in multipart/mixed with encoded names", () => {
    const content = bytesToBase64(new Uint8Array(200).fill(7));
    const raw = buildMime({
      ...base,
      messageId: "<m1@example.com>",
      attachments: [
        { filename: 'a "b".pdf', contentType: "application/pdf", content },
        { filename: "견적서.pdf", contentType: "application/pdf", content },
      ],
    });
    expect(raw).toContain("Message-ID: <m1@example.com>\r\n");
    expect(raw).toMatch(/^Content-Type: multipart\/mixed; boundary=/m);
    expect(raw).toContain('Content-Disposition: attachment;\r\n filename="a \\"b\\".pdf"');
    expect(raw).toContain("filename*=UTF-8''%EA%B2%AC%EC%A0%81%EC%84%9C.pdf");
    const lines = raw.split("\r\n");
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(78);
  });
});
