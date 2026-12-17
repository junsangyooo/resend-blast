/**
 * Public, unauthenticated routes:
 *  - /u/:token — unsubscribe and resubscribe. GET shows a confirm page; POST acts (RFC 8058 one-click: mail
 *    clients POST "List-Unsubscribe=One-Click" to the List-Unsubscribe URL). The token is HMAC-signed
 *    (core/unsubscribe), so nobody can act on an address they did not get a link for. Pages carry no script,
 *    a strict CSP, and never say whether an address is on a list.
 *  - /a/:id — images hosted for email HTML (R2 assets/<id>).
 */
import { Hono, type Context } from 'hono';
import type { Settings } from '@email-blast/api';
import { escapeHtml } from '@email-blast/core/mime';
import { canSelfResubscribe } from '@email-blast/core/suppression';
import { resubscribeUrl, verifyUnsubToken } from '@email-blast/core/unsubscribe';
import { auditStmt } from '../lib/audit';
import type { AppEnv } from '../lib/env';
import { isoNow, randomToken } from '../lib/ids';
import { getSettings } from '../lib/settings';
import { getSuppressionReason, selfResubscribeStmt, suppressStmt } from '../services/sends/suppressions';

/** Unsubscribe pages (/u/…) and hosted email images (/a/…). */
export const publicRoutes = new Hono<AppEnv>();

type Lang = 'ko' | 'en';
type PageKind = 'unsub' | 'unsubDone' | 'resub' | 'resubDone' | 'resubBlocked' | 'invalid' | 'unavailable';

const COPY: Record<Lang, Record<PageKind, { title: string; button?: string }> & { address: string; resubLink: string; contact: string }> = {
  ko: {
    unsub: { title: '수신거부', button: '수신거부' },
    unsubDone: { title: '수신거부 완료' },
    resub: { title: '수신 재개', button: '다시 받기' },
    resubDone: { title: '수신 재개 완료' },
    resubBlocked: { title: '수신 재개 불가' },
    invalid: { title: '잘못된 링크' },
    unavailable: { title: '일시적 오류' },
    address: '받는 주소',
    resubLink: '다시 받기',
    contact: '문의',
  },
  en: {
    unsub: { title: 'Unsubscribe', button: 'Unsubscribe' },
    unsubDone: { title: 'Unsubscribed' },
    resub: { title: 'Resubscribe', button: 'Resubscribe' },
    resubDone: { title: 'Resubscribed' },
    resubBlocked: { title: 'Resubscribe unavailable' },
    invalid: { title: 'Invalid link' },
    unavailable: { title: 'Temporarily unavailable' },
    address: 'Address',
    resubLink: 'Resubscribe',
    contact: 'Contact',
  },
};

/** "ab***@example.com": enough for the person to recognise their address, not enough to harvest it. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  const local = email.slice(0, at);
  return `${local.slice(0, Math.min(2, local.length - 1) || 1)}***${email.slice(at)}`;
}

function langOf(c: Context<AppEnv>, settings: Settings): Lang {
  const first = (c.req.header('accept-language') ?? '').split(',')[0]?.trim().toLowerCase() ?? '';
  if (first.startsWith('ko')) return 'ko';
  if (first.startsWith('en')) return 'en';
  return settings.workspace.language === 'en' ? 'en' : 'ko';
}

function page(
  o: { lang: Lang; kind: PageKind; brand: string; email?: string; link?: string; contactEmail?: string },
  status: 200 | 400 | 503 = 200,
): Response {
  const t = COPY[o.lang];
  const nonce = randomToken(16);
  const rows = [
    o.brand ? `<p class="brand">${escapeHtml(o.brand)}</p>` : '',
    `<h1>${escapeHtml(t[o.kind].title)}</h1>`,
    o.email ? `<p>${escapeHtml(t.address)} · ${escapeHtml(maskEmail(o.email))}</p>` : '',
    t[o.kind].button ? `<form method="post"><button type="submit">${escapeHtml(t[o.kind].button!)}</button></form>` : '',
    o.link ? `<p><a href="${escapeHtml(o.link)}">${escapeHtml(t.resubLink)}</a></p>` : '',
    o.contactEmail ? `<p>${escapeHtml(t.contact)} · ${escapeHtml(o.contactEmail)}</p>` : '',
  ].filter(Boolean);
  const html = `<!DOCTYPE html><html lang="${o.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(t[o.kind].title)}</title>
<style nonce="${nonce}">body{margin:0;font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI','Apple SD Gothic Neo',sans-serif;color:#1f2328;background:#f6f8fa}
main{max-width:420px;margin:12vh auto;padding:32px;background:#fff;border:1px solid #d0d7de;border-radius:8px}
h1{font-size:20px;margin:0 0 16px}.brand{color:#57606a;font-size:14px;margin:0 0 8px}
button{font:inherit;padding:8px 20px;border:0;border-radius:6px;background:#1f2328;color:#fff;cursor:pointer}</style></head>
<body><main>${rows.join('\n')}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex',
    },
  });
}

async function context(c: Context<AppEnv>) {
  const settings = await getSettings(c.env.DB);
  const lang = langOf(c, settings);
  const brand = settings.brand.companyName || settings.workspace.name;
  const secret = c.env.UNSUBSCRIBE_SECRET ?? '';
  const token = secret ? await verifyUnsubToken(c.req.param('token'), secret) : null;
  return { settings, lang, brand, secret, token };
}

publicRoutes.get('/u/:token', async (c) => {
  const { lang, brand, secret, token } = await context(c);
  if (!secret) return page({ lang, kind: 'unavailable', brand }, 503);
  if (!token) return page({ lang, kind: 'invalid', brand }, 400);
  return page({ lang, kind: token.purpose, brand, email: token.email });
});

publicRoutes.post('/u/:token', async (c) => {
  const { settings, lang, brand, secret, token } = await context(c);
  if (!secret) return page({ lang, kind: 'unavailable', brand }, 503);
  if (!token) return page({ lang, kind: 'invalid', brand }, 400);
  const db = c.env.DB;
  const actor = 'public:unsubscribe';
  if (token.purpose === 'unsub') {
    await db.batch([
      suppressStmt(db, token.email, 'unsubscribe', token.sendId ? `send:${token.sendId}` : 'link', isoNow()),
      auditStmt(db, actor, 'suppression.unsubscribe', token.email, { send: token.sendId || null }),
    ]);
    const link = await resubscribeUrl(token.email, token.sendId, { secret, appBaseUrl: new URL(c.req.url).origin });
    return page({ lang, kind: 'unsubDone', brand, email: token.email, link });
  }
  // Bounces and complaints are lifted by the operator only; an address that is not suppressed just stays so.
  const reason = await getSuppressionReason(db, token.email);
  if (reason && !canSelfResubscribe(reason)) {
    return page({ lang, kind: 'resubBlocked', brand, email: token.email, contactEmail: settings.brand.contactEmail || undefined });
  }
  await db.batch([selfResubscribeStmt(db, token.email), auditStmt(db, actor, 'suppression.resubscribe', token.email, { send: token.sendId || null })]);
  return page({ lang, kind: 'resubDone', brand, email: token.email });
});

const ASSET_ID = /^[0-9a-z]{10,40}$/;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

publicRoutes.get('/a/:id', async (c) => {
  const id = c.req.param('id');
  const obj = ASSET_ID.test(id) ? await c.env.RAW.get(`assets/${id}`) : null;
  const type = obj?.httpMetadata?.contentType ?? '';
  if (!obj || !IMAGE_TYPES.has(type)) {
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' } });
  }
  return new Response(obj.body, {
    headers: {
      'Content-Type': type,
      'Content-Length': String(obj.size),
      'Cache-Control': 'public, max-age=31536000, immutable',
      ETag: obj.httpEtag,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  });
});
