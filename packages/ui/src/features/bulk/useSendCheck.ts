import { useCallback, useEffect, useRef, useState } from 'react';
import type { Limits, SendInput, SendMode, SendPreview } from '@email-blast/api';
import { api, host } from '../../lib/api';
import { useQuery } from '../../lib/query';

/** Limits read from Cloudflare are trusted this long before a send; older ones are read again first. */
export const LIMITS_FRESH_MS = 2 * 60_000;

export interface LimitsState {
  data: Limits | undefined;
  error: unknown;
  retry: () => void;
  /** Cloudflare mode: reading the account's limits through the host. */
  refreshing: boolean;
  refreshError: unknown;
  /** Reads Cloudflare's current limits (Cloudflare mode) and the Worker's bars. Never throws. */
  refresh: () => Promise<void>;
  /** Whether the limits are fresh enough to start a send on. Resend limits are the Worker's own count. */
  fresh: () => boolean;
}

/**
 * The limit bars. In Cloudflare mode the account's limit is read again through the host on open and before a
 * send (`onRead` lets the screen reload settings, which keep the recipient mode). A failed read keeps the last
 * known values (shown with their read time) and the Worker still enforces the cap.
 */
export function useLimits(mode: SendMode | 'none', onRead: () => void): LimitsState {
  const q = useQuery(() => api.limits(), []);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const readAt = useRef<number | null>(null);
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  const { set } = q;

  const refresh = useCallback(async () => {
    if (mode !== 'cloudflare') return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      const limits = await host.refreshLimits();
      readAt.current = Date.now();
      set(() => limits);
      onReadRef.current();
    } catch (e) {
      setRefreshError(e);
    } finally {
      setRefreshing(false);
    }
  }, [mode, set]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const fresh = useCallback(() => mode !== 'cloudflare' || (readAt.current !== null && Date.now() - readAt.current < LIMITS_FRESH_MS), [mode]);
  return { data: q.data, error: q.error, retry: q.retry, refreshing, refreshError, refresh, fresh };
}

export interface PreviewState {
  /** The last answer and the form it was made for. */
  result: { key: string; data: SendPreview } | { key: string; error: unknown } | null;
  loading: boolean;
  /** Check again now (before the confirm step); resolves with the new preview or throws. */
  run: () => Promise<SendPreview>;
}

/** Counts recipients for the form as it is (nothing is sent), half a second after the last change. */
export function usePreview(input: SendInput | null, key: string): PreviewState {
  const [result, setResult] = useState<PreviewState['result']>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const inputRef = useRef(input);
  inputRef.current = input;

  const fetchNow = useCallback(async (k: string): Promise<SendPreview> => {
    const body = inputRef.current;
    if (!body) throw new Error('Preview needs a complete form');
    const mine = ++seq.current;
    setLoading(true);
    try {
      const data = await api.previewSend(body);
      if (mine === seq.current) setResult({ key: k, data });
      return data;
    } catch (error) {
      if (mine === seq.current) setResult({ key: k, error });
      throw error;
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  const ready = input !== null;
  useEffect(() => {
    if (!ready) {
      seq.current++;
      setResult(null);
      setLoading(false);
      return;
    }
    const h = setTimeout(() => void fetchNow(key).catch(() => undefined), 500);
    return () => clearTimeout(h);
  }, [ready, key, fetchNow]);

  const run = useCallback(() => fetchNow(key), [fetchNow, key]);
  return { result, loading, run };
}
