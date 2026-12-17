/**
 * Uploaded email HTML: strip what must never run or load from the page, and find the images that point at
 * files on the uploader's computer (they need uploading before the email can be sent).
 * The preview iframe is sandboxed without scripts as well; this keeps the stored HTML clean too.
 */

const DROP = ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'form', 'noscript', 'portal'];

/** What was removed, by kind, so the screen can name it ('스크립트 2 · 폼 1 제거'). */
export type RemovedKind = 'script' | 'frame' | 'form' | 'handler' | 'link' | 'other';
export const REMOVED_KINDS: readonly RemovedKind[] = ['script', 'frame', 'form', 'handler', 'link', 'other'];
const KIND_OF_TAG: Record<string, RemovedKind> = {
  script: 'script',
  iframe: 'frame',
  frame: 'frame',
  frameset: 'frame',
  object: 'frame',
  embed: 'frame',
  applet: 'frame',
  portal: 'frame',
  form: 'form',
};
const URL_ATTRS = ['href', 'src', 'action', 'formaction', 'background', 'poster', 'xlink:href'];
const SAFE_URL = /^(https?:|mailto:|tel:|cid:|data:image\/(png|jpe?g|gif|webp);|#|\/|\.|[\w-]+(\/|\.|$))/i;

export interface SanitizeReport {
  html: string;
  /** Elements and attributes removed (shown as one line after upload). */
  removed: number;
  /** The same count by kind (kinds with nothing removed are absent). */
  kinds: Partial<Record<RemovedKind, number>>;
}

/** Keep the document as written (doctype, head styles) minus scripts, frames, forms, handlers and script URLs. */
export function sanitizeEmailHtml(src: string): SanitizeReport {
  const doc = new DOMParser().parseFromString(src, 'text/html');
  let removed = 0;
  const kinds: Partial<Record<RemovedKind, number>> = {};
  const note = (kind: RemovedKind) => {
    removed++;
    kinds[kind] = (kinds[kind] ?? 0) + 1;
  };
  for (const el of Array.from(doc.querySelectorAll(DROP.join(',')))) {
    // A dropped element inside another dropped one (a script in a form) is already gone with its parent.
    if (!el.isConnected) continue;
    el.remove();
    note(KIND_OF_TAG[el.localName] ?? 'other');
  }
  for (const el of Array.from(doc.querySelectorAll('meta[http-equiv]'))) {
    if (/refresh|set-cookie/i.test(el.getAttribute('http-equiv') ?? '')) {
      el.remove();
      note('other');
    }
  }
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().replace(/[\u0000-\u001f\s]+/g, '');
      const scriptUrl = URL_ATTRS.includes(name) && value && !SAFE_URL.test(value);
      const styleUrl = name === 'style' && /expression\(|javascript:|url\(\s*['"]?\s*(javascript|vbscript):/i.test(attr.value);
      if (name.startsWith('on') || name === 'srcdoc' || scriptUrl || styleUrl) {
        el.removeAttribute(attr.name);
        note(name.startsWith('on') ? 'handler' : 'link');
      }
    }
  }
  const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>\n` : '';
  return { html: `${doctype}${doc.documentElement.outerHTML}`, removed, kinds };
}

const REMOTE = /^(https?:|data:|cid:)/i;

/** File name a local image path refers to (`images/hero.png` → `hero.png`), lowercased. */
export function baseName(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? '';
  return decodeURIComponentSafe(clean.slice(clean.lastIndexOf('/') + 1)).toLowerCase();
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** `<img src>` values that are not on the web (relative or file paths). */
export function localImages(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = new Set<string>();
  for (const img of Array.from(doc.querySelectorAll('img[src]'))) {
    const src = img.getAttribute('src')!.trim();
    if (src && !REMOTE.test(src)) out.add(src);
  }
  return [...out];
}

/** Point local image paths at uploaded URLs, matched by file name. Returns the new HTML and what still points nowhere. */
export function replaceLocalImages(html: string, uploaded: Map<string, string>): { html: string; missing: string[] } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const missing = new Set<string>();
  let changed = false;
  for (const img of Array.from(doc.querySelectorAll('img[src]'))) {
    const src = img.getAttribute('src')!.trim();
    if (!src || REMOTE.test(src)) continue;
    const url = uploaded.get(baseName(src));
    if (url) {
      img.setAttribute('src', url);
      changed = true;
    } else missing.add(src);
  }
  if (!changed) return { html, missing: [...missing] };
  const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>\n` : '';
  return { html: `${doctype}${doc.documentElement.outerHTML}`, missing: [...missing] };
}

/** Image sources a mail app can show: web addresses, inline data images and attached (cid:) parts. */
const SHOWABLE = /^(https?:\/\/|data:image\/|cid:)/i;
/** Sources the app can try to load itself (cid: parts exist only in the sent mail). */
const LOADABLE = /^(https?:\/\/|data:image\/)/i;

/** Every `<img>` source, trimmed and once each ('' for an image without one). */
export function imageSources(html: string): string[] {
  if (!html.trim()) return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...new Set(Array.from(doc.querySelectorAll('img'), (img) => (img.getAttribute('src') ?? '').trim()))];
}

/**
 * Sources that cannot show for the recipient whatever happens: missing or empty, or not a web, data or cid address
 * (a path on the uploader's computer, `file:`). Load failures of the rest are found by trying them (`loadableImages`).
 */
export function brokenImages(html: string): string[] {
  return imageSources(html).filter((src) => !SHOWABLE.test(src));
}

export function loadableImages(html: string): string[] {
  return imageSources(html).filter((src) => LOADABLE.test(src));
}
