import { describe, expect, it } from 'vitest';
import type { SendCounts, SendStatus } from '@email-blast/api';
import { retryTimedOut, sendActions, stopFact, tracksEvents } from './status';
import { DICT } from '../../lib/i18n/dict';

const counts = (c: Partial<SendCounts>): SendCounts => ({
  total: 0, queued: 0, sent: 0, failed: 0, skipped: 0, delivered: 0, opened: 0, bounced: 0, complained: 0, replied: 0, ...c,
});

describe('send actions', () => {
  it('offers Retry failed once a send is over with failed recipients', () => {
    const retry = (status: SendStatus, failed: number) => sendActions({ status, counts: counts({ failed }) }).retry;
    expect(retry('done', 3)).toBe(true);
    expect(retry('stopped', 1)).toBe(true);
    expect(retry('failed', 2)).toBe(true);
    expect(retry('done', 0)).toBe(false);
    expect(retry('sending', 3)).toBe(false);
    expect(retry('scheduled', 3)).toBe(false);
  });
});

describe('retry failed', () => {
  it('names the failed recipients that timed out: they may already have the mail', () => {
    expect(retryTimedOut(counts({ failed: 3 }))).toBeNull();
    expect(retryTimedOut(counts({ failed: 3, timedOut: 0 }))).toBeNull();
    expect(retryTimedOut(counts({ failed: 3, timedOut: 2 }))).toEqual({ key: 'history.retryTimedOut', n: 2 });
    expect(DICT.ko['history.retryTimedOut']).toBe('시간 초과 {n}명 포함 · 이미 받았을 수 있음');
    expect(DICT.en['history.retryTimedOut']).toBe('{n} timed out · may have received it');
  });
});

describe('stop', () => {
  it('counts the rows being handed to the carrier apart: they may still go out', () => {
    expect(stopFact(counts({ queued: 120 }))).toEqual({ key: 'history.stopFact', left: 120, inFlight: 0 });
    expect(stopFact(counts({ queued: 120, inFlight: 20 }))).toEqual({ key: 'history.stopFactInFlight', left: 100, inFlight: 20 });
    expect(stopFact(counts({ queued: 20, inFlight: 20 }))).toEqual({ key: 'history.stopInFlightOnly', left: 0, inFlight: 20 });
    expect(stopFact(counts({ queued: 0 }))).toEqual({ key: 'history.resumeEmpty', left: 0, inFlight: 0 });
  });
});

describe('event counts', () => {
  it('only Resend reports delivery, opens, bounces and complaints', () => {
    expect(tracksEvents({ mode: 'resend' })).toBe(true);
    expect(tracksEvents({ mode: 'cloudflare' })).toBe(false);
  });
});
