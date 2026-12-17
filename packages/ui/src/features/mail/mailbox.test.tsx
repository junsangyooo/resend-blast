import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conditional } from '@email-blast/api';
import type { Query } from '../../lib/query';
import { render } from '../../test/render';
import { POLL_FAST_MS, POLL_SLOW_MS, useConditionalPoll } from './mailbox';

let latest: Query<number>;
function Probe({ load }: { load: (etag: string | null) => Promise<Conditional<number>> }) {
  latest = useConditionalPoll(load);
  return <span>{latest.data ?? '-'}</span>;
}

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
let hidden = false;
const setHidden = async (v: boolean) => {
  hidden = v;
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
};

/** A server whose summary is `value` with ETag `"<value>"`: an If-None-Match for the same value is unchanged. */
function server() {
  const s = { value: 1, calls: [] as (string | null)[] };
  const load = vi.fn(async (etag: string | null): Promise<Conditional<number>> => {
    s.calls.push(etag);
    const tag = `"${s.value}"`;
    return etag === tag ? { changed: false, etag: tag } : { changed: true, data: s.value, etag: tag };
  });
  return { s, load };
}

describe('useConditionalPoll', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks with the last ETag and slows down while nothing changes, up to the slow pace', async () => {
    const { s, load } = server();
    const r = await render(<Probe load={load} />);
    await advance(0);
    expect(r.host.textContent).toBe('1');
    expect(s.calls).toEqual([null]);
    await advance(POLL_FAST_MS);
    expect(s.calls).toEqual([null, '"1"']);
    // Unchanged: the next one waits twice as long.
    await advance(POLL_FAST_MS);
    expect(s.calls).toHaveLength(2);
    await advance(POLL_FAST_MS);
    expect(s.calls).toHaveLength(3);
    await advance(POLL_SLOW_MS * 4);
    const gaps = s.calls.length;
    await advance(POLL_SLOW_MS);
    expect(s.calls.length - gaps).toBe(1);
    expect(r.host.textContent).toBe('1');
    await r.unmount();
  });

  it('a change shows at once and brings back the fast pace', async () => {
    const { s, load } = server();
    const r = await render(<Probe load={load} />);
    await advance(POLL_FAST_MS * 7); // slowed down by now
    s.value = 2;
    const before = s.calls.length;
    await advance(POLL_SLOW_MS);
    expect(r.host.textContent).toBe('2');
    const after = s.calls.length;
    expect(after).toBeGreaterThan(before);
    await advance(POLL_FAST_MS);
    expect(s.calls.length).toBe(after + 1);
    await r.unmount();
  });

  it('does not poll while the window is hidden and asks as soon as it shows again', async () => {
    const { s, load } = server();
    const r = await render(<Probe load={load} />);
    await advance(0);
    await setHidden(true);
    await advance(POLL_SLOW_MS * 3);
    expect(s.calls).toEqual([null]);
    s.value = 3;
    await setHidden(false);
    expect(s.calls).toEqual([null, '"1"']);
    expect(r.host.textContent).toBe('3');
    await r.unmount();
  });

  it('retry asks at once; an error keeps the last data', async () => {
    const { s, load } = server();
    const r = await render(<Probe load={load} />);
    await advance(0);
    load.mockRejectedValueOnce(new Error('offline'));
    await act(async () => latest.retry());
    await advance(0);
    expect(s.calls).toHaveLength(1); // the rejected call is not recorded by the fake
    expect(load).toHaveBeenCalledTimes(2);
    expect(latest.error).toBeInstanceOf(Error);
    expect(r.host.textContent).toBe('1');
    await advance(POLL_FAST_MS);
    expect(latest.error).toBeNull();
    await r.unmount();
  });
});
