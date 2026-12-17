import { describe, it, expect } from "vitest";
import { kstInputToDate, toKstParts } from "./kst";
import {
  AD_SUBJECT_PREFIX, UNSUB_FOOTER_LINES, addsUnsubFooter, ensureUnsubFooter, ensureUnsubFooterText, hasUnsubLink, purposeSubject, unsubFooterLines, withPurpose,
} from "./unsub-footer";
import { dueAction, validateScheduleTime } from "./schedule-rules";

const TZ = "Asia/Seoul";

describe("kst", () => {
  it("converts KST wall clock to the right UTC instant", () => {
    expect(kstInputToDate("2026-11-12", "09:30", TZ)!.toISOString()).toBe("2026-11-12T00:30:00.000Z");
    expect(kstInputToDate("2026-01-01", "00:10", TZ)!.toISOString()).toBe("2025-12-31T15:10:00.000Z");
  });
  it("is independent of US daylight saving dates", () => {
    // Around the 2026 US DST switch (Mar 8) KST stays UTC+9.
    expect(kstInputToDate("2026-03-08", "18:00", TZ)!.toISOString()).toBe("2026-03-08T09:00:00.000Z");
    expect(kstInputToDate("2026-07-01", "18:00", TZ)!.toISOString()).toBe("2026-07-01T09:00:00.000Z");
  });
  it("rejects invalid input", () => {
    expect(kstInputToDate("2026-02-31", "09:00", TZ)).toBeNull();
    expect(kstInputToDate("2026-11-12", "24:00", TZ)).toBeNull();
    expect(kstInputToDate("", "09:00", TZ)).toBeNull();
  });
  it("round-trips", () => {
    const d = kstInputToDate("2026-11-12", "09:05", TZ)!;
    expect(toKstParts(d, TZ)).toEqual({ date: "2026-11-12", time: "09:05" });
  });
});

describe("unsub footer", () => {
  it("appends once before </body> and is idempotent", () => {
    const html = "<html><body><p>hi</p></body></html>";
    const out = ensureUnsubFooter(html, "ad");
    expect(hasUnsubLink(out)).toBe(true);
    expect(out.indexOf("data-eb-unsub-footer")).toBeLessThan(out.indexOf("</body>"));
    expect(ensureUnsubFooter(out, "ad")).toBe(out);
  });
  it("leaves emails that already have a link untouched", () => {
    const html = '<body><a href="%%UNSUB_URL%%">x</a></body>';
    expect(ensureUnsubFooter(html, "ad")).toBe(html);
    expect(ensureUnsubFooter(html, "notice")).toBe(html);
    expect(addsUnsubFooter({ html, text: "" })).toBe(false);
  });
  it("adds the text line once and leaves empty text empty", () => {
    const out = ensureUnsubFooterText("Hello\n\n", "ad");
    expect(out.startsWith("Hello\n\n--\n")).toBe(true);
    expect(hasUnsubLink(out)).toBe(true);
    expect(ensureUnsubFooterText(out, "ad")).toBe(out);
    expect(ensureUnsubFooterText("", "notice")).toBe("");
  });
  it("states advertising only for ad mail", () => {
    const html = "<body><p>hi</p></body>";
    expect(ensureUnsubFooter(html, "ad")).toContain("광고성 정보");
    expect(ensureUnsubFooter(html, "notice")).not.toContain("광고");
    expect(ensureUnsubFooter(html, "notice")).toContain("수신 거부");
    expect(ensureUnsubFooterText("Hi", "ad")).toContain("광고성 정보");
    expect(ensureUnsubFooterText("Hi", "notice")).not.toContain("광고");
  });
  it("prefixes the subject of ad mail once", () => {
    expect(purposeSubject("12월 소식", "ad")).toBe(`${AD_SUBJECT_PREFIX}12월 소식`);
    expect(purposeSubject("(광고) 12월 소식", "ad")).toBe("(광고) 12월 소식");
    expect(purposeSubject("12월 소식", "notice")).toBe("12월 소식");
  });
  it("withPurpose applies subject and both footers, keeping empty html empty", () => {
    const ad = withPurpose({ subject: "S", html: "<body>x</body>", text: "x", id: "t1" }, "ad");
    expect(ad).toMatchObject({ id: "t1", subject: "(광고) S" });
    expect(ad.html).toContain('data-eb-unsub-footer="ad"');
    expect(ad.text).toContain("Unsubscribe: %%UNSUB_URL%%");
    expect(withPurpose({ subject: "S", html: "", text: "x" }, "notice").html).toBe("");
    expect(UNSUB_FOOTER_LINES.notice[0]).toBe("더 이상 받지 않으려면 수신 거부");
  });
  it("writes one language when given, and names the sender of ad mail", () => {
    const sender = { name: "Acme <Inc>", postalAddress: "서울시 1", contact: "help@acme.test" };
    const ko = withPurpose({ subject: "S", html: "<body>x</body>", text: "x" }, "ad", { lang: "ko", sender });
    expect(ko.html).toContain("광고성 정보");
    expect(ko.html).not.toContain("advertisement");
    expect(ko.html).toContain("발신: Acme &lt;Inc&gt; · 서울시 1 · help@acme.test");
    expect(ko.text).toContain("발신: Acme <Inc> · 서울시 1 · help@acme.test");
    const en = withPurpose({ subject: "S", html: "<body>x</body>", text: "x" }, "ad", { lang: "en", sender: { name: "Acme" } });
    expect(en.html).not.toContain("광고");
    expect(en.text).toContain("From: Acme");
    expect(en.subject).toBe("(광고) S");
    // A notice carries no sender line; without a language both lines stay.
    expect(withPurpose({ subject: "S", html: "<body>x</body>", text: "" }, "notice", { sender }).html).not.toContain("Acme");
    expect(unsubFooterLines("notice")).toEqual([...UNSUB_FOOTER_LINES.notice]);
    expect(unsubFooterLines("ad", { lang: "en", sender: { name: "Acme", postalAddress: " " } })).toEqual([UNSUB_FOOTER_LINES.ad[1], "From: Acme"]);
  });
});

describe("schedule rules", () => {
  const boot = 1_000_000;
  it("runs due schedules created while the server is up, marks earlier ones missed", () => {
    expect(dueAction({ status: "scheduled", scheduledAt: new Date(boot + 5000).toISOString() }, boot + 6000, boot)).toBe("run");
    expect(dueAction({ status: "scheduled", scheduledAt: new Date(boot - 5000).toISOString() }, boot + 1000, boot)).toBe("missed");
    expect(dueAction({ status: "scheduled", scheduledAt: new Date(boot + 60000).toISOString() }, boot + 1000, boot)).toBe("none");
    expect(dueAction({ status: "completed", scheduledAt: new Date(boot).toISOString() }, boot + 1000, boot)).toBe("none");
  });
  it("validates lead time", () => {
    const now = Date.now();
    expect(validateScheduleTime(new Date(now + 30_000), now)).toBe("too_soon");
    expect(validateScheduleTime(new Date(now + 5 * 60_000), now)).toBeNull();
    expect(validateScheduleTime(new Date(now + 100 * 86400_000), now)).toBe("too_far");
    expect(validateScheduleTime(new Date(Number.NaN), now)).toBe("invalid");
  });
});

import { parseZonedInstant } from "./schedule-rules";
describe("parseZonedInstant", () => {
  it("accepts only instants with an explicit zone", () => {
    expect(parseZonedInstant("2026-11-12T00:30:00.000Z")!.toISOString()).toBe("2026-11-12T00:30:00.000Z");
    expect(parseZonedInstant("2026-11-12T09:30+09:00")!.toISOString()).toBe("2026-11-12T00:30:00.000Z");
    expect(parseZonedInstant("2026-11-12T09:30")).toBeNull();
    expect(parseZonedInstant("tomorrow")).toBeNull();
    expect(parseZonedInstant(123)).toBeNull();
  });
});
