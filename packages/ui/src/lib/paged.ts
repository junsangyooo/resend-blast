import { useCallback, useEffect, useRef, useState } from 'react';
import type { Page } from '@email-blast/api';

/**
 * A cursor-paged list ("더 보기"). Like useQuery, three outcomes stay apart: `items === undefined` means the
 * first page is not known yet, `error` is a failed first page (never an empty list), `moreError` is a failed
 * later page (the rows already shown stay).
 */
export interface Paged<T> {
  items: T[] | undefined;
  error: unknown;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  moreError: unknown;
  loadMore: () => void;
  /** Reload from the first page. */
  retry: () => void;
  /** Change the rows shown (after a remove), without a reload. */
  set: (update: (items: T[]) => T[]) => void;
}

export interface PagedOptions<T> {
  /**
   * Reload the first page every n ms while the page is visible (progress of running sends). Rows of later
   * pages stay, matched by `key` so a row that moved up is not shown twice.
   */
  pollMs?: number;
  key?: (row: T) => string;
}

interface State<T> {
  items: T[] | undefined;
  firstLen: number;
  cursor: string | null;
  error: unknown;
  loading: boolean;
  loadingMore: boolean;
  moreError: unknown;
}

const EMPTY = { items: undefined, firstLen: 0, cursor: null, error: null, loading: false, loadingMore: false, moreError: null };

/** `load(cursor)` fetches one page; `deps` restart from the first page (a new search clears the old rows). */
export function usePaged<T>(load: ((cursor?: string) => Promise<Page<T>>) | null, deps: unknown[], opts: PagedOptions<T> = {}): Paged<T> {
  const [s, setS] = useState<State<T>>(EMPTY);
  const seq = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const keyRef = useRef(opts.key);
  keyRef.current = opts.key;

  const first = useCallback((keep: boolean) => {
    const fn = loadRef.current;
    if (!fn) return;
    const mine = ++seq.current;
    setS((p) => (keep ? { ...p, loading: true } : { ...EMPTY, loading: true }));
    fn().then(
      (page) => {
        if (mine !== seq.current) return;
        setS((p) => {
          const key = keyRef.current;
          // A poll keeps the rows of later pages (they are not reloaded).
          const tail = keep && p.items && key ? p.items.slice(p.firstLen).filter((r) => !page.items.some((n) => key(n) === key(r))) : [];
          const hadMore = keep && p.items && p.items.length > p.firstLen;
          return {
            ...EMPTY,
            items: [...page.items, ...tail],
            firstLen: page.items.length,
            cursor: hadMore ? p.cursor : page.nextCursor,
          };
        });
      },
      (e: unknown) => {
        if (mine !== seq.current) return;
        // A failed poll keeps what is shown; a failed first load is an error, not an empty list.
        setS((p) => (keep && p.items ? { ...p, loading: false, loadingMore: false } : { ...EMPTY, error: e }));
      },
    );
  }, []);

  useEffect(() => {
    if (!load) {
      setS(EMPTY);
      return;
    }
    first(false);
    return () => {
      seq.current++;
    };
    // `load` is read through loadRef; the deps say when it means something new (and when it turns on or off).
  }, [load === null, ...deps]);

  useEffect(() => {
    if (!opts.pollMs || !load) return;
    const h = setInterval(() => {
      if (document.visibilityState === 'visible') first(true);
    }, opts.pollMs);
    return () => clearInterval(h);
  }, [opts.pollMs, load === null, ...deps]);

  const now = useRef(s);
  now.current = s;
  const loadMore = useCallback(() => {
    const fn = loadRef.current;
    const { cursor, loadingMore } = now.current;
    if (!fn || !cursor || loadingMore) return;
    const mine = seq.current;
    setS((p) => ({ ...p, loadingMore: true, moreError: null }));
    fn(cursor).then(
      (page) => {
        if (mine !== seq.current) return;
        const key = keyRef.current;
        setS((q) => {
          const have = q.items ?? [];
          const fresh = key ? page.items.filter((r) => !have.some((h) => key(h) === key(r))) : page.items;
          return { ...q, items: [...have, ...fresh], cursor: page.nextCursor, loadingMore: false };
        });
      },
      (e: unknown) => {
        if (mine !== seq.current) return;
        setS((q) => ({ ...q, loadingMore: false, moreError: e }));
      },
    );
  }, []);

  const retry = useCallback(() => first(false), [first]);
  const set = useCallback((u: (items: T[]) => T[]) => setS((p) => (p.items ? { ...p, items: u(p.items) } : p)), []);

  return {
    items: s.items,
    error: s.error,
    loading: s.loading,
    hasMore: Boolean(s.cursor),
    loadingMore: s.loadingMore,
    moreError: s.moreError,
    loadMore,
    retry,
    set,
  };
}
