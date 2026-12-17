// Test-only brand (values follow the legacy brand settings template). Not exported from the package index.
import type { Brand } from "../brand";

const ASSET_BASE = "https://cdn.example.com/assets";

export const testBrand: Brand = {
  identity: { companyName: "Acme Robotics" },
  auth: { senderDomain: "send.example.com" },
  senders: {
    orgName: "Acme Robotics",
    postalAddress: "",
    contactEmail: "inquiry@example.com",
  },
  email: {
    colors: {
      teal: "#5b5bf0",
      mint: "#7c7cff",
      ink: "#0f0f1a",
      body: "#4a4a55",
      sub: "#6a6a75",
      muted: "#8a8a95",
      hair: "#eceef5",
      cardBorder: "#e0e2ec",
      tealTintBg: "#eef0ff",
      tealTintBorder: "#dce0ff",
    },
    surfaces: { pageBg: "#f5f5f5", card: "#ffffff", cardBorder: "#e5e5e5" },
    mono: "Menlo,'SF Mono',Consolas,'Liberation Mono',monospace",
    headerLogo: { url: `${ASSET_BASE}/header-logo.png`, alt: "Acme Robotics", width: 130 },
    footerLogo: { url: `${ASSET_BASE}/footer-logo.png`, alt: "Acme Robotics", link: "https://www.example.com", width: 100, height: 16 },
    socialIcons: {
      x: `${ASSET_BASE}/x-logo.png`,
      linkedin: `${ASSET_BASE}/linkedin-logo.png`,
      youtube: `${ASSET_BASE}/youtube-logo.png`,
    },
    social: { x: "", linkedin: "", youtube: "https://video.example.com/@example" },
    defaultInquiry: "inquiry@example.com",
  },
};
