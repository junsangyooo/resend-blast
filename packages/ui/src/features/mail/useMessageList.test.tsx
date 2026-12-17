import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListMessagesQuery, MailboxSummary, MessagePage } from '@email-blast/api';
import type { Query } from '../../lib/query';
import { render } from '../../test/render';

const { listMessages } = vi.hoisted(() => ({ listMessages: vi.fn<(q: ListMessagesQuery) => Promise<MessagePage>>() }));
vi.mock('../../lib/api', () => ({ api: { listMessages } }));

import { LIST_POLL_MS, useMessageList } from './useMessageList';

let latest: Query<MessagePage>;
function Probe({ query, searching, mailbox }: { query: ListMessagesQuery; searching: boolean; mailbox: MailboxSummary | undefined }) {
  latest = useMessageList(query, searching, mailbox);
  return null;
}

const count = (total: number, unread = 0) => ({ total, unread });
const summary = (inbox: { total: number; unread: number }, archive = count(0)): MailboxSummary => ({
  workspace: { name: null },
  domains: [],
  addresses: [],
  folders: { inbox, sent: count(0), archive, trash: count(0) },
});

const SEARCH: ListMessagesQuery = { folder: 'inbox', q: 'invoice' };
const PLAIN: ListMessagesQuery = { folder: 'inbox' };
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe('useMessageList', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    listMessages.mockReset();
    // A Worker that counts unless asked not to (countUnparsed: false omits the count).
    listMessages.mockImplementation(async (q) => ({ items: [], nextCursor: null, ...(q.countUnparsed === false ? {} : { unparsed: 4 }) }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does not poll a search or filter: the poll interval passes with no request', async () => {
    const r = await render(<Probe query={SEARCH} searching mailbox={summary(count(10))} />);
    await advance(0);
    expect(listMessages).toHaveBeenCalledTimes(1);
    await advance(LIST_POLL_MS * 3);
    expect(listMessages).toHaveBeenCalledTimes(1);
    await r.unmount();
  });

  it('keeps polling a plain folder view', async () => {
    const r = await render(<Probe query={PLAIN} searching={false} mailbox={summary(count(10))} />);
    await advance(0);
    await advance(LIST_POLL_MS);
    expect(listMessages).toHaveBeenCalledTimes(2);
    await r.unmount();
  });

  it('reloads a search when the mailbox summary shows new mail in its folder, without the count, keeping the count shown', async () => {
    const r = await render(<Probe query={SEARCH} searching mailbox={summary(count(10))} />);
    await advance(0);
    expect(listMessages.mock.calls[0]![0].countUnparsed).toBeUndefined();
    expect(latest.data?.unparsed).toBe(4);
    // The sidebar's conditional poll got a new ETag: one more message in the inbox.
    await r.rerender(<Probe query={SEARCH} searching mailbox={summary(count(11, 1))} />);
    await advance(0);
    expect(listMessages).toHaveBeenCalledTimes(2);
    expect(listMessages.mock.calls[1]![0]).toEqual({ ...SEARCH, countUnparsed: false });
    expect(latest.data?.unparsed).toBe(4);
    await r.unmount();
  });

  it('does not reload a search for read-state changes or mail in another folder', async () => {
    const r = await render(<Probe query={SEARCH} searching mailbox={summary(count(10, 3))} />);
    await advance(0);
    await r.rerender(<Probe query={SEARCH} searching mailbox={summary(count(10, 2))} />);
    await r.rerender(<Probe query={SEARCH} searching mailbox={summary(count(10, 2), count(5))} />);
    await advance(0);
    expect(listMessages).toHaveBeenCalledTimes(1);
    await r.unmount();
  });

  it("the person's reload (retry) counts again", async () => {
    const r = await render(<Probe query={SEARCH} searching mailbox={summary(count(10))} />);
    await advance(0);
    await act(async () => latest.retry());
    await advance(0);
    expect(listMessages).toHaveBeenCalledTimes(2);
    expect(listMessages.mock.calls[1]![0]).toEqual(SEARCH);
    await r.unmount();
  });
});
