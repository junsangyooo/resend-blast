import { afterEach, describe, expect, it } from 'vitest';
import type { Limits, Settings } from '@email-blast/api';
import { I18nProvider } from '../../lib/i18n';
import { render } from '../../test/render';
import { FooterLines } from './AutoFooter';
import { Rates } from './Composer';

afterEach(() => {
  document.body.innerHTML = '';
});

const settings = (language: 'ko' | 'en', companyName = 'Studio Example') =>
  ({
    workspace: { name: 'w', timezone: 'Asia/Seoul', language },
    brand: { companyName, color: '#5B5BF0', logoUrl: null, footerText: '', postalAddress: '1 Example St', contactEmail: 'hello@example.com' },
  }) as Pick<Settings, 'workspace' | 'brand'>;
const template = { html: '<p>Hi</p>', text: '' };

describe('footer preview', () => {
  it('shows the lines the send adds: the workspace language only, and the sender line on ad mail', async () => {
    const ad = await render(<I18nProvider><FooterLines purpose="ad" template={template} settings={settings('ko')} /></I18nProvider>);
    expect(ad.host.textContent).toContain('본 메일은 광고성 정보입니다');
    expect(ad.host.textContent).toContain('발신: Studio Example · 1 Example St · hello@example.com');
    expect(ad.host.textContent).not.toContain('This email is an advertisement');
    document.body.innerHTML = '';

    const notice = await render(<I18nProvider><FooterLines purpose="notice" template={template} settings={settings('en')} /></I18nProvider>);
    expect(notice.host.textContent).toContain('To stop receiving these emails, unsubscribe.');
    expect(notice.host.textContent).not.toContain('Studio Example');
    expect(notice.host.textContent).not.toContain('수신 거부');
  });

  it('shows nothing until the settings are known, or when the email links unsubscribe itself', async () => {
    const waiting = await render(<I18nProvider><FooterLines purpose="ad" template={template} settings={undefined} /></I18nProvider>);
    expect(waiting.host.textContent).toBe('');
    const own = await render(<I18nProvider><FooterLines purpose="ad" template={{ html: '<a href="%%UNSUB_URL%%">x</a>', text: '' }} settings={settings('ko')} /></I18nProvider>);
    expect(own.host.textContent).toBe('');
  });
});

describe('rates', () => {
  const limits = (rates: Limits['rates']): Limits => ({ mode: 'cloudflare', bars: [], cap: null, rates });
  it('says "not tracked" in Cloudflare mode instead of 0%', async () => {
    const r = await render(<I18nProvider><Rates limits={limits({ bounce: 0, complaint: 0, sample: 0, tracked: false })} /></I18nProvider>);
    expect(r.host.textContent).toBe('Bounce and complaint rates not tracked · Cloudflare mode');
    expect(r.host.textContent).not.toContain('%');
  });
});
