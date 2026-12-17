/**
 * Brand values that core modules need, passed in by the caller (core never reads a config file).
 *
 * The shape mirrors the matching parts of the legacy app's brand settings file, so a legacy brand object
 * (or one loaded from settings storage) can be passed as-is. Only the fields core actually reads
 * are listed; extra fields are ignored.
 */

/** Email color tokens. Key names are historical (teal/mint = accent/CTA) and must stay as they are. */
export type EmailColors = {
  /** Accent/highlight (kicker, numbers, stat, links). */
  teal: string;
  /** CTA button background. */
  mint: string;
  /** Headings. */
  ink: string;
  /** Body text. */
  body: string;
  /** Secondary text. */
  sub: string;
  /** Footer/comments. */
  muted: string;
  /** Divider. */
  hair: string;
  /** Card (grid) border. */
  cardBorder: string;
  /** Badge background. */
  tealTintBg: string;
  /** Badge border. */
  tealTintBorder: string;
};

/** The four colors allowed in inline formatting (text spans). */
export type InlineColors = Pick<EmailColors, "ink" | "body" | "teal" | "muted">;

export type EmailBrand = {
  colors: EmailColors;
  /** Email skeleton colors (page background, card). */
  surfaces: { pageBg: string; card: string; cardBorder: string };
  /** Monospace font stack (CSS font-family value). */
  mono: string;
  /** Default header logo (used when spec.logo is unset). */
  headerLogo: { url: string; alt: string; width: number };
  /** Footer logo + click link. */
  footerLogo: { url: string; alt: string; link: string; width: number; height: number };
  /** Footer social icon images. */
  socialIcons: { x: string; linkedin: string; youtube: string };
  /** Footer social links (an empty string hides that icon). */
  social: { x: string; linkedin: string; youtube: string };
  /** Default footer inquiry email (when footer.inquiryEmail is unset). */
  defaultInquiry: string;
};

export type Brand = {
  identity: {
    /** Sender organization as recipients see it (used in AI prompts and examples). */
    companyName: string;
  };
  auth: {
    /** Allowed sending (From) domain (used for the preview sample address). */
    senderDomain: string;
  };
  senders: {
    /** Legal sender name (Korea's Network Act Article 50(4)) — compliance footer. */
    orgName: string;
    /** Physical postal address (CAN-SPAM). Omitted from the footer if empty. */
    postalAddress: string;
    /** Compliance contact email (List-Unsubscribe mailto). */
    contactEmail: string;
  };
  email: EmailBrand;
};

/** The workspace brand as stored in settings (settings.brand in @email-blast/api). */
export type BrandSettings = {
  companyName: string;
  /** Accent color, #rrggbb. */
  color: string;
  logoUrl: string | null;
  footerText: string;
  postalAddress: string;
  contactEmail: string;
};

const HEX6 = /^#[0-9a-f]{6}$/i;

/** Mix `hex` toward white by `t` (0..1). Hex only (no rgba) for Outlook. */
function tint(hex: string, t: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c + (255 - c) * t));
  return `#${ch.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG relative luminance of #rrggbb. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const INK = "#0f0f1a";

/** The CTA background: the accent lightened (at least 20%, like the legacy palette) until dark ink on it reads at 4.5:1. */
function ctaShade(accent: string): string {
  const ink = luminance(INK);
  for (let t = 0.2; t < 0.95; t += 0.05) {
    const bg = tint(accent, t);
    if ((luminance(bg) + 0.05) / (ink + 0.05) >= 4.5) return bg;
  }
  return tint(accent, 0.95);
}

/**
 * Full renderer brand from the few values a person sets in settings. Neutral grays are fixed; the accent
 * drives links/kicker (teal), the CTA background (a lighter shade with dark text, like the legacy palette)
 * and badge tints. No logo → logo rows are left out. No social links.
 */
export function brandFromSettings(b: BrandSettings, opts: { senderDomain?: string } = {}): Brand {
  const accent = HEX6.test(b.color ?? "") ? b.color.toLowerCase() : "#5b5bf0";
  const name = (b.companyName ?? "").trim();
  const logo = (b.logoUrl ?? "").trim();
  return {
    identity: { companyName: name },
    auth: { senderDomain: opts.senderDomain || "example.com" },
    senders: { orgName: name, postalAddress: (b.postalAddress ?? "").trim(), contactEmail: (b.contactEmail ?? "").trim() },
    email: {
      colors: {
        teal: accent,
        mint: ctaShade(accent),
        ink: INK,
        body: "#4a4a55",
        sub: "#6a6a75",
        muted: "#8a8a95",
        hair: "#eceef5",
        cardBorder: "#e0e2ec",
        tealTintBg: tint(accent, 0.92),
        tealTintBorder: tint(accent, 0.84),
      },
      surfaces: { pageBg: "#f5f5f5", card: "#ffffff", cardBorder: "#e5e5e5" },
      mono: "Menlo,'SF Mono',Consolas,'Liberation Mono',monospace",
      headerLogo: { url: logo, alt: name, width: 130 },
      footerLogo: { url: logo, alt: name, link: "", width: 100, height: 0 },
      socialIcons: { x: "", linkedin: "", youtube: "" },
      social: { x: "", linkedin: "", youtube: "" },
      defaultInquiry: (b.contactEmail ?? "").trim(),
    },
  };
}
