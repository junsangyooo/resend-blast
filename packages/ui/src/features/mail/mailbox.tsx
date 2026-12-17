import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Conditional, Label, MailboxSummary, SavedFilter, Settings } from '@email-blast/api';
import { api } from '../../lib/api';
import { useQuery, type Query } from '../../lib/query';

/** The sidebar counts: every 15 s after a change, doubling while nothing changes, up to 2 min. */
export const POLL_FAST_MS = 15_000;
export const POLL_SLOW_MS = 120_000;

/**
 * A summary polled with If-None-Match: an unchanged answer is a 304 with no body. Polls faster after a change,
 * slower while nothing changes, not at all while the window is hidden, and once as soon as it shows again.
 * `retry` (after the person changed something) asks at once and goes back to the fast pace.
 */
export function useConditionalPoll<T>(load: (etag: string | null) => Promise<Conditional<T>>): Query<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [kick, setKick] = useState(0);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const etag = useRef<string | null>(null);
  const has = useRef(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = POLL_FAST_MS;
    let busy = false;
    const visible = () => document.visibilityState === 'visible';
    const schedule = () => {
      clearTimeout(timer);
      if (alive && visible()) timer = setTimeout(() => void poll(), delay);
    };
    const poll = async () => {
      if (busy) return;
      busy = true;
      setLoading(true);
      try {
        const r = await loadRef.current(has.current ? etag.current : null);
        if (!alive) return;
        if (r.changed) {
          etag.current = r.etag;
          has.current = true;
          setData(r.data);
          delay = POLL_FAST_MS;
        } else {
          delay = Math.min(delay * 2, POLL_SLOW_MS);
        }
        setError(null);
      } catch (e) {
        if (!alive) return;
        setError(e);
      } finally {
        busy = false;
        if (alive) {
          setLoading(false);
          schedule();
        }
      }
    };
    const onVisible = () => {
      if (visible()) void poll();
      else clearTimeout(timer);
    };
    document.addEventListener('visibilitychange', onVisible);
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [kick]);

  const retry = useCallback(() => setKick((n) => n + 1), []);
  const set = useCallback((u: (prev: T | undefined) => T | undefined) => setData((p) => u(p)), []);
  return { data, error, loading, retry, set };
}

const Ctx = createContext<Query<MailboxSummary> | null>(null);

interface MailMeta {
  /** Labels for chips, pickers and the sidebar. */
  labels: Query<Label[]>;
  /** Workspace settings: saved filters, AI reply-draft options, the default sender. */
  settings: Query<Settings>;
  /**
   * Change the saved filters. Reads the stored list first (another window may have changed it), applies `update`
   * and writes the whole list (settings arrays replace).
   */
  updateSavedFilters: (update: (list: SavedFilter[]) => SavedFilter[]) => Promise<void>;
}

const MetaCtx = createContext<MailMeta | null>(null);

/**
 * Folder, domain and address counts for the sidebar and the mail screen (new mail: useConditionalPoll),
 * plus labels and settings the mail screens share.
 */
export function MailboxProvider({ children }: { children: ReactNode }) {
  const mailbox = useConditionalPoll((etag) => api.mailboxIfChanged(etag));
  const labels = useQuery(() => api.labels(), []);
  const settings = useQuery(() => api.settings(), []);
  const setSettings = settings.set;
  const updateSavedFilters = useCallback(
    async (update: (list: SavedFilter[]) => SavedFilter[]) => {
      const fresh = await api.settings();
      const next = await api.patchSettings({ mail: { savedFilters: update(fresh.mail.savedFilters) } });
      setSettings(() => next);
    },
    [setSettings],
  );
  const meta = useMemo(() => ({ labels, settings, updateSavedFilters }), [labels, settings, updateSavedFilters]);
  return (
    <Ctx.Provider value={mailbox}>
      <MetaCtx.Provider value={meta}>{children}</MetaCtx.Provider>
    </Ctx.Provider>
  );
}

export function useMailbox(): Query<MailboxSummary> {
  const q = useContext(Ctx);
  if (!q) throw new Error('useMailbox outside MailboxProvider');
  return q;
}

export function useMailMeta(): MailMeta {
  const m = useContext(MetaCtx);
  if (!m) throw new Error('useMailMeta outside MailboxProvider');
  return m;
}
