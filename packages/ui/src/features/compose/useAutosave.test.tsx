import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/render';
import { AUTOSAVE_MS, useAutosave, type Autosave } from './useAutosave';

let latest: Autosave;

function Probe({ value, version, save }: { value: string; version: number; save: (v: string) => Promise<void> }) {
  latest = useAutosave(value, version, save);
  return <span>{latest.status}</span>;
}

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe('useAutosave', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('saves nothing until the person edits', async () => {
    const save = vi.fn(async () => {});
    const r = await render(<Probe value="loaded" version={0} save={save} />);
    await advance(AUTOSAVE_MS * 2);
    expect(save).not.toHaveBeenCalled();
    expect(r.host.textContent).toBe('idle');
    await r.unmount();
  });

  it('waits for a pause in typing, then saves the latest value once', async () => {
    const save = vi.fn(async (_v: string) => {});
    const r = await render(<Probe value="" version={0} save={save} />);
    await r.rerender(<Probe value="a" version={1} save={save} />);
    await advance(AUTOSAVE_MS - 100);
    await r.rerender(<Probe value="ab" version={2} save={save} />);
    await advance(AUTOSAVE_MS - 100);
    await r.rerender(<Probe value="abc" version={3} save={save} />);
    expect(save).not.toHaveBeenCalled();
    expect(r.host.textContent).toBe('pending');
    await advance(AUTOSAVE_MS);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('abc');
    expect(r.host.textContent).toBe('saved');
    await r.unmount();
  });

  it('never overlaps saves: an edit during a save is saved right after it', async () => {
    let finish!: () => void;
    const calls: string[] = [];
    const save = vi.fn((v: string) => {
      calls.push(v);
      return calls.length === 1 ? new Promise<void>((res) => (finish = res)) : Promise.resolve();
    });
    const r = await render(<Probe value="" version={0} save={save} />);
    await r.rerender(<Probe value="one" version={1} save={save} />);
    await advance(AUTOSAVE_MS);
    expect(calls).toEqual(['one']);
    await r.rerender(<Probe value="two" version={2} save={save} />);
    await advance(AUTOSAVE_MS * 3);
    // Still one call: the first save has not finished.
    expect(calls).toEqual(['one']);
    await act(async () => finish());
    await advance(0);
    expect(calls).toEqual(['one', 'two']);
    await r.unmount();
  });

  it('flush saves at once; stop drops pending edits', async () => {
    const save = vi.fn(async (_v: string) => {});
    const r = await render(<Probe value="" version={0} save={save} />);
    await r.rerender(<Probe value="x" version={1} save={save} />);
    await act(async () => latest.flush());
    expect(save).toHaveBeenCalledTimes(1);
    await r.rerender(<Probe value="xy" version={2} save={save} />);
    await act(async () => latest.stop());
    await advance(AUTOSAVE_MS * 2);
    expect(save).toHaveBeenCalledTimes(1);
    await r.unmount();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('shows a failure and saves again on retry', async () => {
    let fail = true;
    const save = vi.fn(async (_v: string) => {
      if (fail) throw new Error('offline');
    });
    const r = await render(<Probe value="" version={0} save={save} />);
    await r.rerender(<Probe value="x" version={1} save={save} />);
    await advance(AUTOSAVE_MS);
    expect(r.host.textContent).toBe('error');
    fail = false;
    await act(async () => latest.retry());
    await advance(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(r.host.textContent).toBe('saved');
    await r.unmount();
  });

  it('saves the last edits when the screen closes within the pause', async () => {
    const save = vi.fn(async (_v: string) => {});
    const r = await render(<Probe value="" version={0} save={save} />);
    await r.rerender(<Probe value="x" version={1} save={save} />);
    await advance(AUTOSAVE_MS / 2);
    await r.unmount();
    expect(save).toHaveBeenCalledWith('x');
  });
});
