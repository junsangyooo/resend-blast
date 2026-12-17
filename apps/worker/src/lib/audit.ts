import { isoNow } from './ids';

/** Append to audit_log. Every write an agent or the app makes is recorded. */
export function auditStmt(db: D1Database, actor: string, action: string, target: string | null, detail: unknown = {}) {
  return db
    .prepare('INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(isoNow(), actor, action, target, JSON.stringify(detail ?? {}));
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Dotted names of the fields a patch changes against `current` (objects are followed `depth` levels deep, arrays
 * compare whole). For audit entries of PATCH calls: which fields changed, never the values or the whole body.
 */
export function changedFields(patch: unknown, current: unknown, depth = 3, prefix = ''): string[] {
  if (!isObj(patch)) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(patch)) {
    const path = prefix ? `${prefix}.${k}` : k;
    const cur = isObj(current) ? current[k] : undefined;
    if (isObj(v) && depth > 1) out.push(...changedFields(v, cur, depth - 1, path));
    else if (JSON.stringify(v) !== JSON.stringify(cur)) out.push(path);
  }
  return out;
}
