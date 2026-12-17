import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { LABEL_NAME_MAX, type Label } from '@email-blast/api';
import { api } from './helpers';

const save = (body: unknown) => api('/api/labels', { method: 'POST', body: JSON.stringify(body) });

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM labels').run();
});

describe('labels', () => {
  it('saves the name as typed, up to the limit in characters (emoji count once)', async () => {
    const name = '\u{1F3F7}' + 'x'.repeat(LABEL_NAME_MAX - 1); // 40 characters, 41 UTF-16 units
    const res = await save({ name, color: 'accent' });
    expect(res.status).toBe(200);
    expect((await res.json()) as Label).toMatchObject({ name, color: 'accent' });
  });

  it('refuses a name over the limit instead of cutting it', async () => {
    const res = await save({ name: 'x'.repeat(LABEL_NAME_MAX + 1) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid');
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM labels').first<{ n: number }>())?.n).toBe(0);
  });

  it('refuses an empty name, a name that is not text and an unknown color; no color means gray', async () => {
    for (const body of [{ name: '  ' }, { name: 5 }, { name: 'Work', color: 'pink' }]) expect((await save(body)).status).toBe(400);
    expect(((await (await save({ name: 'Work' })).json()) as Label).color).toBe('gray');
  });
});
