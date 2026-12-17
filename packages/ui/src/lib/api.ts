import { createClient, createHostClient } from '@email-blast/api';

/**
 * The host (desktop app:// or the Linux server) serves /app-config, /api/*, /host/* and /auth/* on the
 * page's own origin and adds every token itself: the screen never holds one.
 */
const unauthorized = new Set<() => void>();

/** Same-origin fetch that reports a 401 from /api or /host (server mode: the session ended). */
const watchedFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (res.status === 401) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, window.location.href).pathname;
    if (path.startsWith('/api/') || path.startsWith('/host/')) unauthorized.forEach((fn) => fn());
  }
  return res;
};

export const api = createClient({ baseUrl: '', fetch: watchedFetch });
export const host = createHostClient({ baseUrl: '', fetch: watchedFetch });

/** Called on every 401 from /api or /host. Returns the unsubscribe function. */
export function onUnauthorized(fn: () => void): () => void {
  unauthorized.add(fn);
  return () => {
    unauthorized.delete(fn);
  };
}

/** Opens http(s)/mailto links in the default browser (the desktop app intercepts window.open). */
export function openExternal(url: string) {
  if (/^(https?:|mailto:)/i.test(url)) window.open(url, '_blank', 'noopener');
}
