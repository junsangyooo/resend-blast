import { describe, it, expect } from "vitest";
import {
  renderTemplate, migrateSpec, sanitizeInline,
  fillPlaceholders,
  UNSUB_PLACEHOLDER, type TemplateSpec, type Block,
} from "./blocks";
import { testBrand as brand } from "./__fixtures__/brand";
import { brandFromSettings } from "./brand";

const TEAL = brand.email.colors.teal;
const MINT = brand.email.colors.mint;
const COLORS = brand.email.colors;

let seq = 0;
function mk(type: any, props: Partial<Block> = {}): Block {
  seq += 1;
  return { id: `t${seq}`, type, ...props } as Block;
}
const base = (blocks: Block[]): TemplateSpec => ({
  subject: "테스트 제목",
  showLogo: true,
  showFooter: true,
  blocks,
});

describe("renderTemplate (flat model)", () => {
  it("wraps content in a 600px centered table on the page background", () => {
    const html = renderTemplate(base([mk("text", { text: "안녕" })]), brand);
    expect(html).toContain(`background-color:${brand.email.surfaces.pageBg}`);
    expect(html).toContain('width="600"');
    expect(html).toContain("안녕");
  });

  it("renders logo header when showLogo is true and omits it when false", () => {
    const logoUrl = brand.email.headerLogo.url;
    const withLogo = renderTemplate(base([mk("text", { text: "x" })]), brand);
    expect(withLogo).toContain(logoUrl);
    const noLogo = renderTemplate({ ...base([mk("text", { text: "x" })]), showLogo: false }, brand);
    expect(noLogo).not.toContain(logoUrl);
  });

  it("tagline under logo is optional (shown only when set)", () => {
    const none = renderTemplate(base([mk("text", { text: "x" })]), brand);
    expect(none).not.toContain("로봇 손을 위한 모델");
    const withTag = renderTemplate({ ...base([mk("text", { text: "x" })]), tagline: "로봇 손을 위한 모델" }, brand);
    expect(withTag).toContain("로봇 손을 위한 모델");
  });

  it("a heading set to mono uses the monospace stack", () => {
    const html = renderTemplate(base([mk("heading", { text: "Code", font: "mono" })]), brand);
    expect(html).toMatch(/<h1[^>]*font-family:Menlo/i);
  });

  it("top heading: large in the body font; kicker teal; mint button with url; badge", () => {
    const html = renderTemplate(base([
      mk("kicker", { text: "You're invited" }),
      mk("heading", { text: "Launch Night\nin Seoul" }),
      mk("badge", { line1: "2026.6.10", line2: "라움아트센터" }),
      mk("text", { text: "한 줄" }),
      mk("button", { label: "참석 신청", url: "https://seoul-event-form.example.com" }),
    ]), brand);
    expect(html).toContain("You&#39;re invited");
    expect(html).toMatch(/<h1[^>]*font-family:inherit/);
    expect(html).toContain(TEAL);
    expect(html).toContain(MINT);
    expect(html).toContain("https://seoul-event-form.example.com");
    expect(html).toContain("Launch Night<br>in Seoul");
    expect(html).toContain("2026.6.10");
  });

  it("heading subnote renders as a small note when present", () => {
    const html = renderTemplate(base([mk("heading", { text: "제목", subnote: "작은 부제" })]), brand);
    expect(html).toContain("제목");
    expect(html).toContain("작은 부제");
  });

  it("numbered list auto-numbers items 01, 02, 03", () => {
    const html = renderTemplate(base([
      mk("numbered", { items: [{ title: "A" }, { title: "B", desc: "설명" }, { title: "C" }] }),
    ]), brand);
    expect(html).toContain(">01<");
    expect(html).toContain(">02<");
    expect(html).toContain(">03<");
    expect(html).toContain("설명");
  });

  it("agenda renders time/label rows", () => {
    const html = renderTemplate(base([mk("agenda", { rows: [{ time: "4:00 PM", label: "오프닝" }] })]), brand);
    expect(html).toContain("4:00 PM");
    expect(html).toContain("오프닝");
  });

  it("image outputs img with src + caption + alt", () => {
    const html = renderTemplate(base([mk("image", { url: "https://img.example.com/a.png", alt: "그림", caption: "캡션" })]), brand);
    expect(html).toContain("https://img.example.com/a.png");
    expect(html).toContain("캡션");
    expect(html).toContain('alt="그림"');
  });

  it("grid renders feature cards with title/desc", () => {
    const html = renderTemplate(base([
      mk("grid", { cols: 2, cardType: "feature", cards: [{ title: "카드A", desc: "설명A" }, { title: "카드B" }] }),
    ]), brand);
    expect(html).toContain("카드A");
    expect(html).toContain("설명A");
    expect(html).toContain("카드B");
  });

  it("grid cta card wraps card in an anchor when url set", () => {
    const html = renderTemplate(base([
      mk("grid", { cols: 2, cardType: "cta", cards: [{ title: "신청", desc: "지금", url: "https://www.example.com/apply" }] }),
    ]), brand);
    expect(html).toContain("https://www.example.com/apply");
    expect(html).toContain("자세히");
  });

  it("grid cta card uses custom btn label when set", () => {
    const html = renderTemplate(base([
      mk("grid", { cols: 2, cardType: "cta", cards: [{ title: "신청", desc: "지금", btn: "신청하기", url: "https://www.example.com/apply" }] }),
    ]), brand);
    expect(html).toContain("신청하기");
    expect(html).not.toContain("자세히");
  });

  it("escapes HTML in user text", () => {
    const html = renderTemplate(base([mk("text", { text: "<script>alert(1)</script>" })]), brand);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("includes preheader hidden text when provided", () => {
    const html = renderTemplate({ ...base([mk("text", { text: "x" })]), preheader: "미리보기 문구" }, brand);
    expect(html).toContain("미리보기 문구");
    expect(html).toContain("display:none");
  });

  it("footer: unsubscribe placeholder + dynamic year + no rgba", () => {
    const html = renderTemplate(base([mk("text", { text: "x" })]), brand);
    expect(html).toContain("수신거부");
    expect(html).toContain(UNSUB_PLACEHOLDER);
    expect(html).toContain(`&copy; ${new Date().getFullYear()}`);
    expect(html).not.toMatch(/rgba\(/);
  });

  it("footer toggles: social + unsubscribe", () => {
    const off = renderTemplate({ ...base([mk("text", { text: "x" })]), footer: { showSocial: false, showUnsubscribe: false } }, brand);
    expect(off).not.toContain("video.example.com/@example");
    expect(off).not.toContain(UNSUB_PLACEHOLDER);
  });

  it("footer toggles: orgName + inquiry off drops the whole sender line", () => {
    const off = renderTemplate({ ...base([mk("text", { text: "x" })]), footer: { showOrgName: false, showInquiry: false } }, brand);
    expect(off).not.toContain("문의:");
    // The company name in the copyright line stays; only the sender-info line disappears.
    expect(off).toContain(`&copy; ${new Date().getFullYear()}`);
    expect(off).not.toMatch(new RegExp(`font-size:11px;[^"]*">\\s*${brand.identity.companyName}`));
  });
});

describe("sanitizeInline (partial formatting)", () => {
  it("keeps bold, drops script, keeps brand color, drops non-brand color", () => {
    const out = sanitizeInline(`<b>강조</b><script>alert(1)</script><span style="color:${TEAL}">teal</span><span style="color:#ff0000">빨강</span>`, COLORS);
    expect(out).toContain("<strong>강조</strong>");
    expect(out).not.toContain("<script");
    expect(out).toContain(`color:${TEAL}`);
    expect(out).not.toContain("#ff0000");
    expect(out).toContain("빨강"); // text is kept, only the non-brand color is ignored
  });
  it("escapes raw text content", () => {
    expect(sanitizeInline("a < b & c", COLORS)).toContain("&lt; b &amp;");
  });
  it("renderTemplate uses sanitized html for text blocks", () => {
    const html = renderTemplate(base([mk("text", { html: '<b>굵게</b> 일반' })]), brand);
    expect(html).toContain("<strong>굵게</strong>");
  });
  it("sanitizeInline is idempotent", () => {
    const x = 'Q&A <strong>b</strong> "q" <u>u</u> 5 < 6';
    const once = sanitizeInline(x, COLORS);
    expect(sanitizeInline(once, COLORS)).toBe(once);
  });
  it("keeps existing entities intact", () => {
    expect(sanitizeInline("R&amp;D & Q&A", COLORS)).toBe("R&amp;D &amp; Q&amp;A");
  });
  it("link href with query params is idempotent too", () => {
    const once = sanitizeInline('<a href="https://www.example.com/?a=1&b=2">링크</a>', COLORS);
    expect(sanitizeInline(once, COLORS)).toBe(once);
    expect(once).toContain("a=1&amp;b=2");
  });
});

describe("sanitizeInline u/s", () => {
  it("passes underline and strikethrough", () => {
    expect(sanitizeInline("<u>밑줄</u> <s>취소</s>", COLORS)).toBe("<u>밑줄</u> <s>취소</s>");
    expect(sanitizeInline("<strike>x</strike><del>y</del>", COLORS)).toBe("<s>x</s><s>y</s>");
  });
  it("still strips scripts/divs", () => {
    expect(sanitizeInline('<script>x</script><div>y</div>', COLORS)).toBe("xy");
  });
});

describe("descHtml partial formatting", () => {
  it("renders sanitized descHtml in numbered items", () => {
    const html = renderTemplate({ subject: "t", showLogo: false, showFooter: false, blocks: [
      { id: "a", type: "numbered", items: [{ title: "T", descHtml: "<u>u</u><script>x</script>" }] },
    ]}, brand);
    expect(html).toContain("<u>u</u>");
    expect(html).not.toContain("<script>");
  });
  it("renders sanitized descHtml in grid cards", () => {
    const html = renderTemplate({ subject: "t", showLogo: false, showFooter: false, blocks: [
      { id: "a", type: "grid", cols: 2, cardType: "feature", cards: [{ title: "T", descHtml: "<s>d</s>" }] },
    ]}, brand);
    expect(html).toContain("<s>d</s>");
  });
});

describe("migrateSpec (legacy -> flat)", () => {
  it("flattens a legacy container tree", () => {
    const legacy: any = {
      subject: "s", showLogo: true, showFooter: false,
      blocks: [{ id: "c1", type: "container", variant: "hero", children: [
        { id: "h1", type: "heading", text: "T" },
        { id: "b1", type: "button", label: "L", url: "https://x" },
      ] }],
    };
    const mig = migrateSpec(legacy);
    expect(mig.blocks.map((b) => b.type)).toEqual(["heading", "button"]);
    const html = renderTemplate(mig, brand);
    expect(html).toContain("T");
    expect(html).toContain("https://x");
  });

  it("converts very-old flat hero block", () => {
    const legacy: any = {
      subject: "s", showLogo: false, showFooter: false,
      blocks: [{ type: "hero", kicker: "K", title: "T", body: "B", dateBadge: { line1: "D1" }, cta: { label: "L", url: "https://x" } }],
    };
    const html = renderTemplate(migrateSpec(legacy), brand);
    expect(html).toContain("T");
    expect(html).toContain("B");
    expect(html).toContain("L");
    expect(html).toContain("https://x");
    expect(html).toContain("K");
    expect(html).toContain("D1");
  });

  it("is idempotent on already-flat specs", () => {
    const spec: any = { subject: "s", showLogo: false, showFooter: false, blocks: [mk("heading", { text: "T" }), mk("text", { text: "p" })] };
    const once = migrateSpec(spec);
    const twice = migrateSpec(once);
    expect(renderTemplate(once, brand)).toBe(renderTemplate(twice, brand));
  });
});

describe("personalization placeholders", () => {
  it("fills {{name}}/{{email}} with escaped values", () => {
    expect(fillPlaceholders("안녕 {{name}}님 ({{email}})", { name: "<b>", email: "a@example.net" })).toBe("안녕 &lt;b&gt;님 (a@example.net)");
  });
  it("empty name -> blank", () => {
    expect(fillPlaceholders("Hi {{name}}", {})).toBe("Hi ");
  });
  it("replaces unsubscribe placeholder with escaped url", () => {
    const out = fillPlaceholders(`<a href="${UNSUB_PLACEHOLDER}">x</a>`, { unsubscribeUrl: "https://e/u?token=a&b=1" });
    expect(out).toContain("token=a&amp;b=1");
    expect(out).not.toContain(UNSUB_PLACEHOLDER);
  });
});

import { renderTemplate as _render, migrateSpec as _migrate } from "./blocks";
import { exampleSpecs } from "./ai/examples";
// The legacy test read every saved template from templates/*.json on disk. Core has no file system,
// so it runs over the AI few-shot examples plus one spec that uses every block type and optional part.
const ALL_BLOCKS: TemplateSpec = {
  subject: "all", preheader: "pre", tagline: "tag", showLogo: true, showFooter: true,
  blocks: [
    { id: "k", type: "kicker", text: "KICK" },
    { id: "h", type: "heading", text: "Title\nline", subnote: "sub" },
    { id: "t1", type: "text", text: "plain\ntext" },
    { id: "t2", type: "text", html: 'rich <b>bold</b> <a href="https://www.example.com/?x=1&y=2">link</a>' },
    { id: "bd", type: "badge", line1: "D1", line2: "Place", line2Href: "https://map", label: "Go", url: "https://go", bottomNote: "bn" },
    { id: "bt", type: "button", label: "Btn", url: "https://btn", topNote: "top", bottomNote: "bottom", btnColor: "teal" },
    { id: "n", type: "numbered", title: "Steps", titleNote: "tn", items: [{ title: "A", desc: "d" }, { title: "B", descHtml: "<u>u</u>" }], bottomNote: "nb" },
    { id: "a", type: "agenda", title: "Agenda", rows: [{ time: "1:00", label: "One" }] },
    { id: "i", type: "image", url: "https://img/a.png", alt: "alt", caption: "cap", title: "it", href: "https://link", width: 300 },
    { id: "d", type: "divider" },
    { id: "g1", type: "grid", cols: 2, cardType: "feature", cards: [{ title: "F", desc: "fd" }, { title: "G", descHtml: "<s>x</s>" }, { title: "H" }] },
    { id: "g2", type: "grid", cols: 3, cardType: "image", cards: [{ img: "https://img/b.png", title: "I", desc: "id" }] },
    { id: "g3", type: "grid", cols: 2, cardType: "stat", cards: [{ value: "99%", title: "S" }] },
    { id: "g4", type: "grid", cols: 2, cardType: "cta", cards: [{ title: "C", desc: "cd", btn: "More", url: "https://cta" }, { title: "No link" }] },
  ],
};
/** The studio preview's data-eb-* attributes and text wrappers, removed. */
const stripAnnotations = (html: string) => html.replace(/<span data-eb-w="1"[^>]*>([^<]*)<\/span>/g, "$1").replace(/ data-eb-[a-z]+="[^"]*"/g, "");
describe("editor annotations", () => {
  it("never change the saved/sent HTML", () => {
    const specs = [...exampleSpecs(brand).map((e) => e.spec), ALL_BLOCKS];
    for (const raw of specs) {
      const spec = _migrate(JSON.parse(JSON.stringify(raw)));
      const plain = _render(spec, brand);
      const ann = _render(spec, brand, { annotate: true });
      expect(ann).not.toBe(plain);
      // the code view (= stripped editor render) is exactly the saved/sent HTML
      expect(stripAnnotations(ann)).toBe(plain);
      // and the plain render has no editor-only wrappers at all
      expect(plain).not.toContain("data-eb-");
    }
  });
});

describe("brandFromSettings", () => {
  const settingsBrand = {
    companyName: "Studio Hana", color: "#5B5BF0", logoUrl: null, footerText: "", postalAddress: "1 Main St", contactEmail: "help@example.com",
  };

  it("derives the palette from the accent color (hex only)", () => {
    const b = brandFromSettings(settingsBrand, { senderDomain: "example.com" });
    expect(b.email.colors.teal).toBe("#5b5bf0");
    expect(b.email.colors.mint).toMatch(/^#[0-9a-f]{6}$/);
    expect(b.senders).toEqual({ orgName: "Studio Hana", postalAddress: "1 Main St", contactEmail: "help@example.com" });
    expect(brandFromSettings({ ...settingsBrand, color: "red" }).email.colors.teal).toBe("#5b5bf0");
  });

  it("lightens the CTA background until its dark text stays readable", () => {
    // The legacy default keeps the legacy shade; a dark brand color gets a much lighter one.
    expect(brandFromSettings(settingsBrand).email.colors.mint).toBe("#7c7cf3");
    // #112233 at the legacy 20% would be #414e5c (dark ink on dark gray); about 5:1 here.
    expect(brandFromSettings({ ...settingsBrand, color: "#112233" }).email.colors.mint).toBe("#7c858f");
  });

  it("renders without empty logo images when no logo is set", () => {
    const html = renderTemplate(base([mk("text", { text: "x" })]), brandFromSettings(settingsBrand));
    expect(html).not.toContain("<img");
    expect(html).toContain("Studio Hana");
    expect(html).toContain("mailto:help@example.com");
    const noContact = renderTemplate(base([mk("text", { text: "x" })]), brandFromSettings({ ...settingsBrand, contactEmail: "" }));
    expect(noContact).not.toContain("mailto:");
  });
});
