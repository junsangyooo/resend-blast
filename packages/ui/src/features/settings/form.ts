import { useCallback, useEffect, useRef, useState } from 'react';
import { capToDaily } from '@email-blast/api';
import type { Key } from '../../lib/i18n';

/** Field → copy key of its error. Empty = valid. */
export type Errors<T> = Partial<Record<keyof T & string, Key>>;

export const hasErrors = (e: Record<string, unknown>) => Object.values(e).some(Boolean);

// ── Field checks (the Worker checks again; these keep the person on the field) ───────────────

export { isEmail } from '@email-blast/core/recipients';
export { isHexColor, isHttpsUrl } from '@email-blast/api';

export function isHttpUrl(s: string): boolean {
  try {
    const p = new URL(s).protocol;
    return p === 'https:' || p === 'http:';
  } catch {
    return false;
  }
}

export const isTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/**
 * A count typed into a field: '' = no limit (null), a whole number in range, or invalid.
 * Thousands separators are allowed ('3,000').
 */
export function parseCount(text: string, min = 1, max = 100_000_000): { ok: true; value: number | null } | { ok: false } {
  const t = text.replace(/[,\s]/g, '');
  if (!t) return { ok: true, value: null };
  if (!/^\d+$/.test(t)) return { ok: false };
  const n = Number(t);
  return n >= min && n <= max ? { ok: true, value: n } : { ok: false };
}

/** Dollars with up to two decimals; '' = no limit. */
export function parseUsd(text: string, max = 100_000): { ok: true; value: number | null } | { ok: false } {
  const t = text.trim();
  if (!t) return { ok: true, value: null };
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return { ok: false };
  const n = Number(t);
  return n <= max ? { ok: true, value: n } : { ok: false };
}

export interface CapInput {
  /** What the field shows after the check (the daily limit when the typed value was above it). */
  text: string;
  value: number | null;
  /** The typed value was above Cloudflare's daily limit and was set to the limit (D14). */
  clamped: boolean;
  invalid: boolean;
}

/**
 * Cloudflare daily cap (D14): the field's maximum is Cloudflare's daily limit. A value above it is set to the
 * limit and the warning line shows; '' = no cap of our own. Unknown limit (not read yet) = no maximum.
 */
export function clampCap(text: string, daily: number | null): CapInput {
  const parsed = parseCount(text, 0);
  if (!parsed.ok) return { text, value: null, clamped: false, invalid: true };
  const capped = capToDaily(parsed.value, daily);
  if (capped !== parsed.value) return { text: String(capped), value: capped, clamped: true, invalid: false };
  return { text: parsed.value === null ? '' : String(parsed.value), value: parsed.value, clamped: false, invalid: false };
}

// ── Section form state ──────────────────────────────────────────────────

export interface SectionForm<T> {
  draft: T | undefined;
  set: (patch: Partial<T>) => void;
  dirty: boolean;
  errors: Errors<T>;
  saving: boolean;
  /** Shown until the next edit ("저장됨"). */
  saved: boolean;
  /** The last save failed (shown next to the button with the cause). */
  error: unknown;
  submit: () => Promise<void>;
  reset: () => void;
}

/**
 * A settings section's form: a draft of `source`, dirty state, inline errors from `validate` (shown after the
 * first save attempt and live from then on), and save. A new `source` (another tab saved) replaces a clean
 * draft but never one with edits.
 */
export function useSectionForm<T extends object>(
  source: T | undefined,
  save: (draft: T) => Promise<unknown>,
  validate: (draft: T) => Errors<T> = () => ({}),
): SectionForm<T> {
  const [draft, setDraft] = useState<T | undefined>(source);
  const [base, setBase] = useState<T | undefined>(source);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const dirtyRef = useRef(false);

  const dirty = draft !== undefined && base !== undefined && JSON.stringify(draft) !== JSON.stringify(base);
  dirtyRef.current = dirty;

  // Keyed by content: callers may build `source` fresh on every render.
  const sourceKey = source === undefined ? undefined : JSON.stringify(source);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  // A source that arrived while the draft had edits: "revert" goes to it, not to the older base.
  const missedRef = useRef(false);
  useEffect(() => {
    if (sourceKey === undefined) return;
    if (dirtyRef.current) {
      missedRef.current = true;
      return;
    }
    missedRef.current = false;
    setDraft(sourceRef.current);
    setBase(sourceRef.current);
  }, [sourceKey]);

  const set = useCallback((patch: Partial<T>) => {
    setDraft((d) => (d === undefined ? d : { ...d, ...patch }));
    setSaved(false);
    setError(null);
  }, []);

  const errors = draft !== undefined && tried ? validate(draft) : {};

  const submit = async () => {
    if (draft === undefined || saving) return;
    setTried(true);
    if (hasErrors(validate(draft))) return;
    setSaving(true);
    setError(null);
    try {
      await save(draft);
      missedRef.current = false;
      setBase(draft);
      setSaved(true);
      setTried(false);
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    const next = missedRef.current && sourceRef.current !== undefined ? sourceRef.current : base;
    missedRef.current = false;
    setDraft(next);
    setBase(next);
    setTried(false);
    setError(null);
  };

  return { draft, set, dirty, errors, saving, saved, error, submit, reset };
}
