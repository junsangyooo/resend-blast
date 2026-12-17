import { RESEND_FREE_PLAN, type Settings, type SettingsPatch } from '@email-blast/api';
import { isoNow } from './ids';
import { parseJson } from './http';

/** Defaults for a fresh workspace. Each top-level key is one row in `settings`. */
export const DEFAULT_SETTINGS: Settings = {
  workspace: { name: '', timezone: 'UTC', language: 'ko' },
  brand: { companyName: '', color: '#5B5BF0', logoUrl: null, footerText: '', postalAddress: '', contactEmail: '' },
  sending: {
    mode: 'none',
    defaultFrom: null,
    defaultFromName: null,
    resendPlan: { ...RESEND_FREE_PLAN },
    cloudflareCap: null,
    cloudflareLimit: null,
  },
  ai: {
    provider: null,
    model: null,
    replyDrafts: { enabled: false, onArrival: false, addresses: [], dailyLimit: 30 },
    budget: { dailyUsd: 1, monthlyUsd: 20 },
    briefing: { enabled: false, time: '08:00' },
  },
  notify: {
    kinds: { mail: true, briefing: true, alerts: true, sends: true, approvals: true },
    approvals: false,
    mailAddresses: [],
    telegram: { chatId: null, linkCode: null, botName: null },
    discord: { channelId: null, approverId: null },
  },
  mail: { savedFilters: [], forwardCopyTo: [] },
};

type Section = keyof Settings;
const SECTIONS = Object.keys(DEFAULT_SETTINGS) as Section[];

function merge<T>(base: T, patch: unknown): T {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return (patch ?? base) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (!(k in out)) continue; // unknown keys are dropped
    const b = out[k];
    out[k] = b !== null && typeof b === 'object' && !Array.isArray(b) && v && typeof v === 'object' && !Array.isArray(v) ? merge(b, v) : v;
  }
  return out as T;
}

export async function getSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const stored = new Map((results ?? []).map((r) => [r.key, r.value]));
  const out = {} as Record<Section, unknown>;
  for (const s of SECTIONS) out[s] = merge(DEFAULT_SETTINGS[s], parseJson(stored.get(s), {}));
  return out as Settings;
}

/** Merge a patch into stored settings and return the result. `extra` statements (audit) run in the same batch. */
export async function patchSettings(db: D1Database, patch: SettingsPatch, extra: D1PreparedStatement[] = []): Promise<Settings> {
  const current = await getSettings(db);
  const now = isoNow();
  const stmts: D1PreparedStatement[] = [];
  for (const s of SECTIONS) {
    if (!(s in patch)) continue;
    const next = merge(current[s], (patch as Record<string, unknown>)[s]);
    (current as Record<Section, unknown>)[s] = next;
    stmts.push(
      db
        .prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .bind(s, JSON.stringify(next), now),
    );
  }
  if (stmts.length) await db.batch([...stmts, ...extra]);
  return current;
}
