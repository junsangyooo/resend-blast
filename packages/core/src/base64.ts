/**
 * Base64 without Node's Buffer (browsers, Workers, Node). Uses the built-in Uint8Array.toBase64/fromBase64
 * where the runtime has them (Workers do: 10 MB in a few ms, which keeps forwards and attachments inside the
 * Workers CPU limit) and falls back to btoa/atob, which is roughly 50 times slower.
 */
type NativeBase64 = { toBase64?: () => string };
type NativeBase64Ctor = { fromBase64?: (s: string) => Uint8Array };

export function bytesToBase64(bytes: Uint8Array): string {
  const native = bytes as Uint8Array & NativeBase64;
  if (typeof native.toBase64 === "function") return native.toBase64();
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const from = (Uint8Array as unknown as NativeBase64Ctor).fromBase64;
  if (typeof from === "function") return from(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Decoded byte length of a base64 string without decoding it. */
export function base64Size(b64: string): number {
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
export function isBase64(s: string): boolean {
  return s.length % 4 === 0 && BASE64_RE.test(s);
}
