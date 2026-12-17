import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../lib/i18n';
import { click, flush, render } from '../test/render';
import { StepGuide } from './StepGuide';
import { ToastProvider } from './ui';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function show(node: Parameters<typeof StepGuide>[0]) {
  localStorage.setItem('eb.lang', 'en');
  const r = await render(
    <I18nProvider>
      <ToastProvider>
        <StepGuide {...node} />
      </ToastProvider>
    </I18nProvider>,
  );
  await flush();
  return r.host;
}

describe('StepGuide', () => {
  it('numbers the steps and shows each part only when given', async () => {
    const host = await show({
      label: 'Example guide',
      steps: [{ text: 'Open the page', fact: 'A short fact' }, { text: 'Paste it', more: <em>extra</em> }, { text: 'Done' }],
    });
    const items = [...host.querySelectorAll('ol[aria-label="Example guide"] > li')];
    expect(items.map((li) => li.querySelector('[aria-hidden]')?.textContent)).toEqual(['1', '2', '3']);
    expect(items[0].textContent).toContain('A short fact');
    expect(items[1].querySelector('em')?.textContent).toBe('extra');
    expect(items[2].querySelectorAll('button, code')).toHaveLength(0);
  });

  it('a link opens the system browser; a link without its url stays off', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const host = await show({ steps: [{ text: 'A', link: { label: 'Open A', url: 'https://example.com/a' } }, { text: 'B', link: { label: 'Open B', url: null } }] });
    const [a, b] = [...host.querySelectorAll('button')];
    expect(b.disabled).toBe(true);
    await click(a);
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener');
  });

  it('every value has its own copy button, named by its label when there is one', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const host = await show({ steps: [{ text: 'Run', copy: [{ label: 'Tool A', value: 'install a' }, 'install b'] }, { text: 'Send', copy: '/start' }] });
    expect([...host.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['install a', 'install b', '/start']);
    expect(host.textContent).toContain('Tool A');
    const copy = [...host.querySelectorAll('button')];
    expect(copy.map((b) => b.getAttribute('aria-label'))).toEqual(['Copy install a', 'Copy install b', 'Copy /start']);
    await click(copy[1]);
    expect(writeText).toHaveBeenCalledWith('install b');
    expect(copy[1].textContent).toBe('Copied');
  });

  it('a copy the browser refuses says so', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async () => Promise.reject(new Error('denied')) } });
    const host = await show({ steps: [{ text: 'Run', copy: 'x' }] });
    await click(host.querySelector('button')!);
    await flush();
    expect(document.body.textContent).toContain("Couldn't copy");
  });
});
