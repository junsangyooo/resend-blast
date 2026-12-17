import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { AiUsage } from '@email-blast/api';
import { I18nProvider } from '../../lib/i18n';
import { render } from '../../test/render';
import { UsageView } from './Usage';

const USAGE: AiUsage = {
  today: { day: '2026-12-17', costUsd: 0.42, requests: 3 },
  month: { costUsd: 1.5, requests: 9 },
  budget: { dailyUsd: 1, monthlyUsd: 20 },
  recent: [{ day: '2026-12-17', costUsd: 0.42, requests: 3 }],
  tasks: [
    { task: 'chat', costUsd: 1, requests: 4 },
    { task: 'reply', costUsd: 0.5, requests: 5 },
  ],
  priceUnknown: false,
};

afterEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
});

async function view(usage: AiUsage, lang: 'ko' | 'en') {
  localStorage.setItem('eb.lang', lang);
  return render(
    <I18nProvider>
      <MemoryRouter>
        <UsageView usage={usage} />
      </MemoryRouter>
    </I18nProvider>,
  );
}

describe('AI usage', () => {
  it('says when a model was priced at the provider\'s highest price', async () => {
    const known = await view(USAGE, 'en');
    expect(known.host.textContent).not.toContain('Price unknown');
    await known.unmount();

    const en = await view({ ...USAGE, priceUnknown: true }, 'en');
    expect(en.host.textContent).toContain('Price unknown');
    expect(en.host.textContent).toContain("counted at the provider's highest price");
    await en.unmount();

    const ko = await view({ ...USAGE, priceUnknown: true }, 'ko');
    expect(ko.host.textContent).toContain('가격 모름');
    expect(ko.host.textContent).toContain('제공사 최고 단가로 집계');
  });

  it('lists chat as its own task', async () => {
    const ko = await view(USAGE, 'ko');
    expect(ko.host.textContent).toContain('대화');
    expect(ko.host.textContent).toContain('답장 초안');
  });
});
