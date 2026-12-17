import { useCallback, useEffect, useRef, useState } from 'react';

export const AUTOSAVE_MS = 1500;

export type AutosaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

export interface Autosave {
  status: AutosaveStatus;
  savedAt: Date | null;
  error: unknown;
  /** Save now if anything changed since the last save, and wait for any save in flight. */
  flush: () => Promise<void>;
  /** Stop: drop the pending change and never save again (send, discard). Waits for a save in flight. */
  stop: () => Promise<void>;
  /** Start saving again after `stop` (a send that failed). */
  resume: () => void;
  /** Save the latest value again after a failure. */
  retry: () => void;
}

/**
 * Debounced autosave. `version` goes up on every edit the person makes; `value` is saved `delayMs` after the
 * last edit. Saves never overlap: an edit made while saving is saved right after. A load or a programmatic
 * fill that keeps `version` saves nothing.
 */
export function useAutosave<T>(value: T, version: number, save: (value: T) => Promise<void>, delayMs = AUTOSAVE_MS): Autosave {
  const [status, setStatus] = useState<AutosaveStatus>('idle');
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef({ value, version, save });
  latest.current = { value, version, save };
  const saved = useRef(version);
  const inFlight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopped = useRef(false);
  const alive = useRef(true);

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const run = useCallback(async (): Promise<void> => {
    while (inFlight.current) await inFlight.current;
    const { value: v, version: n, save: fn } = latest.current;
    if (stopped.current || n === saved.current) return;
    setStatus('saving');
    const job = (async () => {
      try {
        await fn(v);
        saved.current = Math.max(saved.current, n);
        if (!alive.current) return;
        setError(null);
        setSavedAt(new Date());
        setStatus(latest.current.version === saved.current ? 'saved' : 'pending');
      } catch (e) {
        if (!alive.current) return;
        setError(e);
        setStatus('error');
        throw e;
      }
    })();
    // Tracks completion only; the failure itself is reported to the caller of run().
    inFlight.current = job.then(
      () => undefined,
      () => undefined,
    );
    void inFlight.current.then(() => {
      inFlight.current = null;
    });
    await job;
    // Edits made during the save: save them too.
    if (!stopped.current && latest.current.version !== saved.current) await run();
  }, []);

  useEffect(() => {
    if (stopped.current || version === saved.current) return;
    setStatus((s) => (s === 'saving' ? s : 'pending'));
    clearTimer();
    timer.current = setTimeout(() => {
      timer.current = null;
      run().catch(() => undefined);
    }, delayMs);
  }, [version, delayMs, run]);

  // Leaving the screen within the delay still saves the last edits.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const pending = timer.current !== null;
      clearTimer();
      if (pending && !stopped.current) run().catch(() => undefined);
    };
  }, [run]);

  const flush = useCallback(async () => {
    clearTimer();
    await run();
  }, [run]);

  const stop = useCallback(async () => {
    stopped.current = true;
    clearTimer();
    if (inFlight.current) await inFlight.current;
  }, []);

  const resume = useCallback(() => {
    stopped.current = false;
    if (latest.current.version !== saved.current) run().catch(() => undefined);
  }, [run]);

  const retry = useCallback(() => {
    clearTimer();
    run().catch(() => undefined);
  }, [run]);

  return { status, savedAt, error, flush, stop, resume, retry };
}
