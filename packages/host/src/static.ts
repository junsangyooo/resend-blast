/**
 * The built UI, served the same way by the desktop app (app://ui/) and the Linux server: a file under the UI
 * folder, or index.html for client-side routes. Everything else goes to the host (isHostPath).
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/** Paths the host answers (createHostApp); the rest is the UI. */
export function isHostPath(pathname: string): boolean {
  return pathname === '/app-config' || pathname.startsWith('/api/') || pathname.startsWith('/host/');
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

/** The file under `base` for a URL path, or null when the path is malformed or leaves the folder. */
function resolveInside(base: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null; // malformed %-escape
  }
  if (decoded.includes('\0')) return null;
  const target = path.normalize(path.join(base, decoded));
  return target.startsWith(base + path.sep) ? target : null;
}

async function fileResponse(target: string): Promise<Response | null> {
  try {
    if (!(await stat(target)).isFile()) return null;
    const body = await readFile(target);
    // Vite puts content-hashed files in assets/: they never change under the same name.
    const immutable = target.includes(`${path.sep}assets${path.sep}`);
    return new Response(body, {
      headers: {
        'Content-Type': TYPES[path.extname(target)] ?? 'application/octet-stream',
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      },
    });
  } catch {
    return null;
  }
}

/**
 * The UI file for `urlPath`, else the app shell (index.html) for a client-side route. Null for a malformed path,
 * one that leaves `root`, or when the UI is not built.
 */
export async function serveUi(root: string, urlPath: string): Promise<Response | null> {
  const base = path.resolve(root);
  const target = resolveInside(base, urlPath);
  if (!target) return null;
  return (await fileResponse(target)) ?? (await fileResponse(path.join(base, 'index.html')));
}
