/**
 * What a bulk send adds to an email, by its purpose (the same union as MailPurpose in @email-blast/api):
 * - ad: the subject starts with AD_SUBJECT_PREFIX, and a fixed block goes after the content: the advertising
 *   statement with the unsubscribe link, and the sender's name, postal address and contact (Korean law §50 and
 *   CAN-SPAM both want an advertisement to say so and to name its sender).
 * - notice (service or transactional notice): only an unsubscribe line, without the advertising statement.
 * The block is added only when the body has no %%UNSUB_URL%% of its own, outside the email's own layout so it
 * never touches the design. Its language is the workspace language (`lang`); without one it carries both (Korean,
 * then English). `withPurpose` is the one helper the send snapshot, the template test send and the screens'
 * previews all use, so a preview is what the send actually carries when it is given the same options.
 */
import type { Settings } from "@email-blast/api";
import { UNSUB_PLACEHOLDER } from "./personalize";

export type MailPurpose = "notice" | "ad";
export type FooterLang = "ko" | "en";

/** Who sends an advertisement: shown in its footer. Empty parts are left out. */
export interface FooterSender {
  name: string;
  postalAddress?: string;
  contact?: string;
}

export interface FooterOptions {
  /** Footer language (the workspace language). Absent: Korean and English lines both. */
  lang?: FooterLang;
  /** Ad mail: the sender line (company name, postal address, contact address). */
  sender?: FooterSender | null;
}

/**
 * The footer options of this workspace: its language, and the ad sender line from the brand (company name, postal
 * address, contact) when a company name is set. The send, the template test send and the screens' previews all
 * read them here, so a preview carries the same lines as the mail.
 */
export function footerOptions(settings: Pick<Settings, "workspace" | "brand">): FooterOptions {
  const b = settings.brand;
  return {
    lang: settings.workspace.language,
    sender: b.companyName.trim() ? { name: b.companyName, postalAddress: b.postalAddress, contact: b.contactEmail } : null,
  };
}

/** Korean law (정보통신망법 §50) wants advertising mail to say so at the start of the subject. */
export const AD_SUBJECT_PREFIX = "(광고) ";

export function hasUnsubLink(html: string): boolean {
  return html.includes(UNSUB_PLACEHOLDER);
}

/** One footer line: text before the link, the link text, text after it. */
interface Line {
  pre: string;
  link: string;
  post: string;
}

const WORDS: Record<FooterLang, Record<MailPurpose, Line> & { textLabel: Record<MailPurpose, string>; from: string }> = {
  ko: {
    ad: { pre: "본 메일은 광고성 정보입니다. 더 이상 받지 않으시려면 ", link: "수신거부", post: "를 눌러 주세요." },
    notice: { pre: "더 이상 받지 않으려면 ", link: "수신 거부", post: "" },
    textLabel: { ad: "본 메일은 광고성 정보입니다. 수신거부", notice: "수신 거부" },
    from: "발신",
  },
  en: {
    ad: { pre: "This email is an advertisement. To stop receiving these emails, ", link: "unsubscribe", post: "." },
    notice: { pre: "To stop receiving these emails, ", link: "unsubscribe", post: "." },
    textLabel: { ad: "This email is an advertisement. Unsubscribe", notice: "Unsubscribe" },
    from: "From",
  },
};

const langsOf = (opts: FooterOptions): FooterLang[] => (opts.lang ? [opts.lang] : ["ko", "en"]);
const plain = (l: Line) => `${l.pre}${l.link}${l.post}`;

/**
 * The lines as the recipient reads them (Korean, then English). Screens show these greyed under a preview; pass
 * the workspace language to `unsubFooterLines` to show only the line the send carries.
 */
export const UNSUB_FOOTER_LINES: Record<MailPurpose, readonly [string, string]> = {
  ad: [plain(WORDS.ko.ad), plain(WORDS.en.ad)],
  notice: [plain(WORDS.ko.notice), plain(WORDS.en.notice)],
};

/** The footer lines a send of this purpose carries in this language (both languages without one), sender line last. */
export function unsubFooterLines(purpose: MailPurpose, opts: FooterOptions = {}): string[] {
  const sender = purpose === "ad" ? senderLine(opts.sender) : "";
  return langsOf(opts).flatMap((lang) => [plain(WORDS[lang][purpose]), ...(sender ? [`${WORDS[lang].from}: ${sender}`] : [])]);
}

/** "Name · postal address · contact" (one line; empty parts left out). */
function senderLine(s: FooterSender | null | undefined): string {
  if (!s) return "";
  return [s.name, s.postalAddress, s.contact]
    .map((p) => String(p ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const LINK = `style="color:#8a8a8a;text-decoration:underline;"`;
const BOX =
  `max-width:600px;margin:0 auto;padding:16px 20px 28px;text-align:center;` +
  `font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Noto Sans KR',sans-serif;` +
  `font-size:12px;line-height:1.7;color:#8a8a8a;`;

/** The HTML block appended to a body without its own %%UNSUB_URL%%. */
export function unsubFooterHtml(purpose: MailPurpose, opts: FooterOptions = {}): string {
  const sender = purpose === "ad" ? senderLine(opts.sender) : "";
  const lines = langsOf(opts).flatMap((lang) => {
    const l = WORDS[lang][purpose];
    return [`${esc(l.pre)}<a href="${UNSUB_PLACEHOLDER}" ${LINK}>${esc(l.link)}</a>${esc(l.post)}`, ...(sender ? [`${WORDS[lang].from}: ${esc(sender)}`] : [])];
  });
  return `<div data-eb-unsub-footer="${purpose}" style="${BOX}">${lines.join("<br>")}</div>`;
}

/** Plain-text counterpart of unsubFooterHtml (the text/plain part of the same mail). */
export function unsubFooterText(purpose: MailPurpose, opts: FooterOptions = {}): string {
  const sender = purpose === "ad" ? senderLine(opts.sender) : "";
  const lines = langsOf(opts).flatMap((lang) => [
    `${WORDS[lang].textLabel[purpose]}: ${UNSUB_PLACEHOLDER}`,
    ...(sender ? [`${WORDS[lang].from}: ${sender}`] : []),
  ]);
  return `\n\n--\n${lines.join("\n")}\n`;
}

/** Returns html unchanged if it already has an unsubscribe link; otherwise appends the purpose's block. */
export function ensureUnsubFooter(html: string, purpose: MailPurpose, opts: FooterOptions = {}): string {
  if (hasUnsubLink(html)) return html;
  const footer = unsubFooterHtml(purpose, opts);
  const idx = html.toLowerCase().lastIndexOf("</body>");
  if (idx < 0) return html + footer;
  return html.slice(0, idx) + footer + html.slice(idx);
}

/** Text bodies: returns text unchanged if it already has the placeholder; otherwise appends the block. Empty stays empty. */
export function ensureUnsubFooterText(text: string, purpose: MailPurpose, opts: FooterOptions = {}): string {
  if (!text.trim() || hasUnsubLink(text)) return text;
  return text.replace(/\s+$/, "") + unsubFooterText(purpose, opts);
}

/** The subject as sent: ad mail starts with "(광고) " (once, even if the template already has it). */
export function purposeSubject(subject: string, purpose: MailPurpose): string {
  const s = subject.trim();
  if (purpose !== "ad" || s.startsWith(AD_SUBJECT_PREFIX.trim())) return s;
  return AD_SUBJECT_PREFIX + s;
}

/** Whether a send of this purpose adds the footer to this content (false when the body links %%UNSUB_URL%% itself). */
export function addsUnsubFooter(content: { html: string; text: string }): boolean {
  return content.html.trim() ? !hasUnsubLink(content.html) : !!content.text.trim() && !hasUnsubLink(content.text);
}

/** Subject, HTML and text exactly as a send of this purpose carries them (personalization tokens still in). */
export function withPurpose<T extends { subject: string; html: string; text: string }>(content: T, purpose: MailPurpose, opts: FooterOptions = {}): T {
  return {
    ...content,
    subject: purposeSubject(content.subject, purpose),
    html: content.html.trim() ? ensureUnsubFooter(content.html, purpose, opts) : content.html,
    text: ensureUnsubFooterText(content.text, purpose, opts),
  };
}
