/** Time-sortable id: base36 milliseconds + random suffix. */
export function newId(ms = Date.now()): string {
  const rand = crypto.getRandomValues(new Uint8Array(8));
  return ms.toString(36).padStart(9, '0') + Array.from(rand, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 10);
}

export function isoNow(): string {
  return new Date().toISOString();
}

export async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Random URL-safe secret (tokens, webhook secrets). */
export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
