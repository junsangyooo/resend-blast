import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type AssetEntry, type AssetUse } from '@email-blast/api';
import { ToastProvider } from '../../components/ui';
import { I18nProvider } from '../../lib/i18n';
import { click, flush, render } from '../../test/render';
import { ImageLibrary, uploadErrorKey } from './ImageLibrary';

const entry = (id: string, over: Partial<AssetEntry> = {}): AssetEntry => ({
  id,
  url: `https://w.example.com/a/${id}`,
  contentType: 'image/png',
  size: 2048,
  createdAt: '2026-12-16T01:00:00Z',
  inUse: false,
  usedBy: [],
  mine: false,
  ...over,
});

const everywhere: AssetUse[] = [
  { kind: 'signature', id: 'g1', name: 'Team' },
  { kind: 'template', id: 't1', name: 'December news' },
  { kind: 'send', id: 's1', name: 'December' },
  { kind: 'draft', id: 'd1', name: 'Hello' },
];

let calls: { url: string; method: string }[];
let pages: Record<string, () => Response>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  localStorage.setItem('eb.lang', 'ko');
  calls = [];
  pages = {
    '/api/assets': () => json(200, { items: [entry('img1', { inUse: true, usedBy: everywhere }), entry('img2')], nextCursor: 'c1' }),
    '/api/assets?cursor=c1': () => json(200, { items: [entry('img3')], nextCursor: null }),
    'DELETE /api/assets/img1': () => json(200, { ok: true }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method });
      const answer = pages[method === 'GET' ? String(url) : `${method} ${String(url)}`];
      return answer ? answer() : json(404, { error: { code: 'not_found', message: 'x' } });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function library(onPick?: (a: AssetEntry) => void) {
  const r = await render(
    <I18nProvider>
      <ToastProvider>
        <ImageLibrary open onClose={() => undefined} onPick={onPick} />
      </ToastProvider>
    </I18nProvider>,
  );
  await flush();
  const button = (name: string, root: ParentNode = document) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name) ?? null;
  return { ...r, button };
}

describe('ImageLibrary', () => {
  it('lists images with size and use, pages with 더 보기, and picks one', async () => {
    const pick = vi.fn();
    const l = await library(pick);
    const items = [...document.querySelectorAll('ul[aria-label="이미지 보관함"] > li')];
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain('2 KB');
    expect(items[0]!.textContent).toContain('사용 중');
    expect(items[1]!.textContent).not.toContain('사용 중');
    await click(l.button('더 보기')!);
    await flush();
    expect(document.querySelectorAll('ul[aria-label="이미지 보관함"] > li')).toHaveLength(3);
    await click(l.button('선택', items[1]!)!);
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ id: 'img2', url: 'https://w.example.com/a/img2' }));
  });

  it('asks before deleting and says sent mail loses the image; then it is gone from the list', async () => {
    const l = await library();
    const first = document.querySelectorAll('ul[aria-label="이미지 보관함"] > li')[0]!;
    await click(l.button('이미지 삭제', first)!);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    const confirm = [...document.querySelectorAll('dialog')].at(-1)!;
    expect(confirm.textContent).toContain('보낸 메일의 이미지도 사라짐');
    expect(confirm.textContent).toContain('사용 중 · 이메일 1 · 임시보관함 1 · 단체 발송 1 · 서명 1');
    await click(l.button('이미지 삭제', confirm)!);
    await flush();
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([{ url: '/api/assets/img1', method: 'DELETE' }]);
    const left = [...document.querySelectorAll('ul[aria-label="이미지 보관함"] > li')].map((li) => li.querySelector('img')!.getAttribute('src'));
    expect(left).toEqual(['https://w.example.com/a/img2']);
  });

  it('says in English what uses an image, counted by kind', async () => {
    localStorage.setItem('eb.lang', 'en');
    pages['/api/assets'] = () =>
      json(200, { items: [entry('img1', { inUse: true, usedBy: [...everywhere, { kind: 'template', id: 't2', name: 'Sale' }] })], nextCursor: null });
    const l = await library();
    await click(l.button('Delete image', document.querySelector('ul[aria-label="Image library"] > li')!)!);
    const confirm = [...document.querySelectorAll('dialog')].at(-1)!;
    expect(confirm.textContent).toContain('In use: 2 emails, 1 draft, 1 bulk send, 1 signature');
  });

  it('a failed load is an error with retry, not an empty library', async () => {
    let fail = true;
    pages['/api/assets'] = () => (fail ? json(500, { error: { code: 'internal', message: 'x' } }) : json(200, { items: [], nextCursor: null }));
    const l = await library();
    expect(document.body.textContent).toContain('이미지 불러오기 실패');
    expect(document.body.textContent).not.toContain('업로드한 이미지 없음');
    fail = false;
    await click(l.button('재시도')!);
    await flush();
    expect(document.body.textContent).toContain('업로드한 이미지 없음');
  });
});

describe('uploadErrorKey', () => {
  it('a full image storage points to the library; other failures keep their cause', () => {
    expect(uploadErrorKey(new ApiError('rate_limited', 'Image storage is full', 429))).toBe('emails.image.full');
    expect(uploadErrorKey(new ApiError('network', 'x', null))).toBe('common.error.network');
  });
});
