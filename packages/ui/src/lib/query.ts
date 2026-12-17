import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Three outcomes stay apart: data, empty data, and an error. An error is never shown as "nothing".
 * `data === undefined` means "not known yet". New deps clear the old data (no stale list under a new
 * title); `retry` and polling keep it while they reload.
 */
export interface Query<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  retry: () => void;
  set: (updater: (prev: T | undefined) => T | undefined) => void;
}

export interface QueryOptions {
  /** Reload every n ms while the page is visible. */
  pollMs?: number;
}

export function useQuery<T>(load: (() => Promise<T>) | null, deps: unknown[], opts: QueryOptions = {}): Query<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const enabled = load !== null;

  useEffect(() => {
    setData(undefined);
    setError(null);
  }, deps);

  useEffect(() => {
    if (!load) {
      setLoading(false);
      return;
    }
    const mine = ++seq.current;
    setLoading(true);
    load().then(
      (v) => {
        if (mine !== seq.current) return;
        setData(v);
        setError(null);
        setLoading(false);
      },
      (e: unknown) => {
        if (mine !== seq.current) return;
        setError(e);
        setLoading(false);
      },
    );
    return () => {
      // A reload that outlives its deps must not write into the next ones.
      if (mine === seq.current) seq.current++;
    };
    // `load` is a new closure each render: the deps say when it means something new (and when it turns on or off).
  }, [...deps, tick, enabled]);

  useEffect(() => {
    if (!opts.pollMs || !enabled) return;
    const h = setInterval(() => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1);
    }, opts.pollMs);
    return () => clearInterval(h);
  }, [opts.pollMs, enabled]);

  const retry = useCallback(() => setTick((n) => n + 1), []);
  const set = useCallback((u: (prev: T | undefined) => T | undefined) => setData((p) => u(p)), []);
  return { data, error, loading, retry, set };
}
