/**
 * Unsubscribe token — HMAC-SHA256 signed with a server secret (Web Crypto, so the same code runs in the Worker,
 * Node and browsers without node:crypto; signing and checking are therefore async). Server side only: the secret
 * never leaves the Worker.
 * Prevents tampering of the one-time URL embedded in the email body (blocks unsubscribing arbitrary addresses).
 * token = base64url(payload).base64url(hmac), payload = { e: email, s: sendId, p: purpose, t: issuedAtSec }.
 * The format is unchanged from the legacy app, so links in already-sent mail keep verifying with the same secret.
 *
 * The secret and the app URL are passed in by the caller (core never reads env vars). Where the secret
 * comes from — and refusing to start without one in production — is the host app's job.
 */
import { base64ToBytes, bytesToBase64 } from "./base64";
import { timingSafeEqual } from "./timing-safe";

function requireSecret(secret: string): string {
  if (typeof secret !== "string" || !secret) throw new Error("unsubscribe token secret is required");
  return secret;
}

/** HMAC-SHA256 keys by secret: importing a key costs more than one signature, and a send signs one link per recipient. */
const keys = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    if (keys.size > 8) keys.clear();
    keys.set(secret, key);
  }
  return key;
}

async function sign(secret: string, body: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(requireSecret(secret)), new TextEncoder().encode(body));
  return b64url(new Uint8Array(sig));
}

function b64url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlToText(s: string): string {
  const pad = s.length % 4 ? 4 - (s.length % 4) : 0;
  return new TextDecoder().decode(base64ToBytes(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(pad)));
}

export type TokenPurpose = "unsub" | "resub";

/** Options for building unsubscribe/resubscribe links. */
export type UnsubLinkOptions = {
  /** HMAC secret (the legacy app reused AUTH_SESSION_SECRET). */
  secret: string;
  /** App public base URL, e.g. "https://mail.example.com" (trailing slashes are ignored). */
  appBaseUrl: string;
  /** Token issue time (default now); see makeUnsubToken. */
  issuedAt?: Date;
};

/**
 * Signed token for `email` + `sendId`. Throws if `secret` is empty.
 * `issuedAt` (default now) is part of the payload: pass a fixed time (e.g. the send's creation) when the same
 * mail may be built twice and must come out byte-identical (provider idempotency on a retried batch).
 */
export async function makeUnsubToken(email: string, sendId: string, secret: string, purpose: TokenPurpose = "unsub", issuedAt: Date = new Date()): Promise<string> {
  requireSecret(secret);
  const payload = JSON.stringify({ e: String(email).toLowerCase().trim(), s: sendId, p: purpose, t: Math.floor(issuedAt.getTime() / 1000) });
  const body = b64url(new TextEncoder().encode(payload));
  return `${body}.${await sign(secret, body)}`;
}

/**
 * Returns { email, sendId, purpose } if valid, else null. No expiry (unsubscribe must always work).
 * If expectedPurpose is given, only passes when the token's purpose matches (prevents resubscribing via a leaked unsubscribe link).
 * Legacy tokens (no p) are treated as "unsub" — for compatibility with unsubscribe links in already-sent mail.
 * An empty secret verifies nothing (null).
 */
export async function verifyUnsubToken(
  token: string | undefined | null,
  secret: string,
  expectedPurpose?: TokenPurpose
): Promise<{ email: string; sendId: string; purpose: TokenPurpose } | null> {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  try {
    const expected = await sign(secret, body);
    if (!timingSafeEqual(sig, expected)) return null;
    const obj = JSON.parse(b64urlToText(body)) as { e?: string; s?: string; p?: string };
    if (!obj.e || typeof obj.e !== "string") return null;
    const purpose: TokenPurpose = obj.p === "resub" ? "resub" : "unsub"; // legacy/unspecified → unsub
    if (expectedPurpose && purpose !== expectedPurpose) return null;
    return { email: obj.e, sendId: String(obj.s ?? ""), purpose };
  } catch {
    return null;
  }
}

function baseUrl(opts: UnsubLinkOptions): string {
  return String(opts.appBaseUrl ?? "").replace(/\/+$/, "");
}

/**
 * Unsubscribe URL to embed in the email body and the List-Unsubscribe header (HTTPS): `<base>/u/<token>`.
 * The Worker's public page shows a confirm button for GET and suppresses on POST (RFC 8058 one-click).
 */
export async function unsubscribeUrl(email: string, sendId: string, opts: UnsubLinkOptions): Promise<string> {
  return `${baseUrl(opts)}/u/${await makeUnsubToken(email, sendId, opts.secret, "unsub", opts.issuedAt)}`;
}

/**
 * Resubscribe URL — a separate purpose-scoped token (can't resubscribe via a leaked unsubscribe link).
 * Same `/u/` path: the page acts on the token's purpose. Shown after an unsubscribe.
 */
export async function resubscribeUrl(email: string, sendId: string, opts: UnsubLinkOptions): Promise<string> {
  return `${baseUrl(opts)}/u/${await makeUnsubToken(email, sendId, opts.secret, "resub", opts.issuedAt)}`;
}

/** mailto option of List-Unsubscribe (the operator handles these by hand). Null when there is no contact address. */
export function unsubscribeMailto(contactEmail: string | null | undefined): string | null {
  const to = String(contactEmail ?? "").trim();
  return to ? `mailto:${to}?subject=unsubscribe` : null;
}
