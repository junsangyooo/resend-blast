/**
 * Sign-in sessions. The cookie is an HS256 JWT (Web Crypto) that names a session id; the ids live in a small
 * server-side file (DATA_DIR/sessions.json), so signing out ends that session for good. The signing key mixes in
 * a hash of ACCESS_PASSWORD: changing the password signs everyone out.
 */
import type { KeyValueStore } from '@email-blast/host';

export const SESSION_COOKIE = 'eb_session';
export const SESSION_MAX_AGE = 60 * 60 * 24 * 7;

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.length % 4 ? 4 - (s.length % 4) : 0;
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** HMAC key from SESSION_SECRET and a hash of the password (a new password makes every old cookie fail). */
async function signingKey(secret: string, password: string | undefined): Promise<CryptoKey> {
  const pw = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(password ?? '')));
  return crypto.subtle.importKey('raw', enc.encode(`${secret}\n${b64url(pw)}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

interface Claims {
  sub: string;
  sid: string;
  exp: number;
}

async function sign(key: CryptoKey, claims: Claims & { iat: number }): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64url(enc.encode(JSON.stringify(claims)));
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}

async function verify(key: CryptoKey, token: string | undefined, nowSec: number): Promise<Claims | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const hdr = JSON.parse(new TextDecoder().decode(fromB64url(parts[0]))) as { alg?: string };
    if (hdr.alg !== 'HS256') return null;
    const ok = await crypto.subtle.verify('HMAC', key, fromB64url(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(fromB64url(parts[1]))) as Partial<Claims>;
    if (typeof p.exp !== 'number' || p.exp < nowSec || typeof p.sub !== 'string' || !p.sub || typeof p.sid !== 'string' || !p.sid) return null;
    return { sub: p.sub, sid: p.sid, exp: p.exp };
  } catch {
    return null;
  }
}

function cookieValue(req: Request): string | undefined {
  const header = req.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === SESSION_COOKIE) {
      try {
        return decodeURIComponent(v.join('='));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export interface Sessions {
  /** A new session: the cookie value to set. */
  create(sub: string): Promise<string>;
  /** True when the request carries the cookie of a live session. Used by the login gate and by /app-config. */
  signedIn(req: Request): Promise<boolean>;
  /** End the request's session (sign-out). Its cookie stops working even if someone kept a copy. */
  end(req: Request): Promise<void>;
}

/** Key in `store` holding { [session id]: expiry in seconds }. */
const LIVE = 'sessions';

export function createSessions(opts: { secret: string; password: string | undefined; store: KeyValueStore; now?: () => number }): Sessions {
  const nowSec = () => Math.floor((opts.now ?? Date.now)() / 1000);
  const key = signingKey(opts.secret, opts.password);
  let chain: Promise<unknown> = Promise.resolve();

  async function live(): Promise<Record<string, number>> {
    const raw = await opts.store.get(LIVE);
    try {
      const v = raw ? (JSON.parse(raw) as unknown) : {};
      return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, number>) : {};
    } catch {
      return {};
    }
  }

  /** Change the live list one call at a time; expired ids are dropped on every write. */
  function update(fn: (ids: Record<string, number>) => void): Promise<void> {
    const next = chain.then(async () => {
      const t = nowSec();
      const ids = Object.fromEntries(Object.entries(await live()).filter(([, exp]) => typeof exp === 'number' && exp >= t));
      fn(ids);
      await opts.store.set(LIVE, JSON.stringify(ids));
    });
    chain = next.catch(() => undefined);
    return next;
  }

  return {
    async create(sub) {
      const iat = nowSec();
      const sid = b64url(crypto.getRandomValues(new Uint8Array(18)));
      const exp = iat + SESSION_MAX_AGE;
      await update((ids) => {
        ids[sid] = exp;
      });
      return sign(await key, { sub, sid, iat, exp });
    },
    async signedIn(req) {
      const t = nowSec();
      const claims = await verify(await key, cookieValue(req), t);
      if (!claims) return false;
      const exp = (await live())[claims.sid];
      return typeof exp === 'number' && exp >= t;
    },
    async end(req) {
      const claims = await verify(await key, cookieValue(req), nowSec());
      if (claims) await update((ids) => {
        delete ids[claims.sid];
      });
    },
  };
}

/** Constant-time password check: compare SHA-256 digests so length does not leak. */
export async function passwordMatches(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
