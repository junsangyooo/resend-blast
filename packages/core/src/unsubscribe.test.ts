import { describe, it, expect } from "vitest";
import { makeUnsubToken, verifyUnsubToken, unsubscribeUrl, resubscribeUrl, unsubscribeMailto } from "./unsubscribe";

const SECRET = "test-secret";
/** Made by the legacy Buffer-based code (same secret, payload and time). */
const FIXED = "eyJlIjoia2ltQGV4YW1wbGUubmV0IiwicyI6InMxIiwicCI6InVuc3ViIiwidCI6MTc2NzIyNTYwMH0.7uTepFGUVM9BcE-RslgqPu8Sz5e2hnu2Q63L9Bi0xLY";

describe("unsubscribe token", () => {
  it("round-trips a valid token to its email + sendId", async () => {
    const t = await makeUnsubToken("User@example.com", "abc123", SECRET);
    const v = await verifyUnsubToken(t, SECRET);
    expect(v).not.toBeNull();
    expect(v!.email).toBe("user@example.com"); // normalized lowercase
    expect(v!.sendId).toBe("abc123");
  });

  it("rejects a tampered signature", async () => {
    const t = await makeUnsubToken("a@example.com", "s1", SECRET);
    const [body] = t.split(".");
    expect(await verifyUnsubToken(`${body}.deadbeef`, SECRET)).toBeNull();
  });

  it("rejects a tampered payload (email swap)", async () => {
    const t = await makeUnsubToken("a@example.com", "s1", SECRET);
    const sig = t.split(".")[1];
    const forged = btoa(JSON.stringify({ e: "evil@example.com", s: "s1", t: 1 })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(await verifyUnsubToken(`${forged}.${sig}`, SECRET)).toBeNull();
  });

  it("keeps the legacy format: a fixed token still verifies", async () => {
    const t = await makeUnsubToken("kim@example.net", "s1", SECRET, "unsub", new Date("2026-01-01T00:00:00Z"));
    expect(t).toBe(FIXED);
    expect(await verifyUnsubToken(FIXED, SECRET)).toEqual({ email: "kim@example.net", sendId: "s1", purpose: "unsub" });
  });

  it("rejects malformed tokens", async () => {
    expect(await verifyUnsubToken("", SECRET)).toBeNull();
    expect(await verifyUnsubToken("nodot", SECRET)).toBeNull();
    expect(await verifyUnsubToken(null, SECRET)).toBeNull();
  });
});

describe("unsubscribe links", () => {
  const opts = { secret: SECRET, appBaseUrl: "https://worker.example.com/" };
  it("puts purpose-scoped tokens under /u/", async () => {
    const u = await unsubscribeUrl("a@example.com", "s1", opts);
    const r = await resubscribeUrl("a@example.com", "s1", opts);
    expect(u.startsWith("https://worker.example.com/u/")).toBe(true);
    const ut = u.slice("https://worker.example.com/u/".length);
    const rt = r.slice("https://worker.example.com/u/".length);
    expect((await verifyUnsubToken(ut, SECRET, "unsub"))?.email).toBe("a@example.com");
    expect(await verifyUnsubToken(ut, SECRET, "resub")).toBeNull();
    expect((await verifyUnsubToken(rt, SECRET, "resub"))?.purpose).toBe("resub");
  });
  it("is deterministic for a fixed issue time", async () => {
    const at = new Date("2026-12-01T00:00:00Z");
    expect(await unsubscribeUrl("a@example.com", "s1", { ...opts, issuedAt: at })).toBe(await unsubscribeUrl("a@example.com", "s1", { ...opts, issuedAt: at }));
  });
  it("builds the mailto option only with a contact address", () => {
    expect(unsubscribeMailto("help@example.com")).toBe("mailto:help@example.com?subject=unsubscribe");
    expect(unsubscribeMailto("")).toBeNull();
  });
});
