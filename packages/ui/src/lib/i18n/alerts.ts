import { ALERT_COPY, type AlertCode } from '@email-blast/api';
import type { FixableAlert } from '../alerts';
import type { CopyOf, Lang } from './define';

/**
 * Status-code phrases (03-상태와-경고) come from one place, ALERT_COPY in @email-blast/api, which the Worker also
 * uses for Telegram/Discord. Here they become `alert.<code>.title` and, for codes with a fix, `alert.<code>.action`.
 * Titles carry no placeholders (lib/alerts.ts `alertPhrase` fills the full phrase when the params are there).
 */
type AlertKey = `alert.${AlertCode}.title` | `alert.${FixableAlert}.action` | 'alert.unknown.title' | 'alert.unknown.action';

/** A limit alert without its reset time (Cloudflare does not always report one). */
export const RESET_UNKNOWN: Record<Lang, string> = { ko: '초기화 시각 미확인', en: 'Reset time unknown' };

/** A code from a newer Worker that this screen build does not know yet. */
const UNKNOWN: Record<Lang, { title: string; action: string }> = {
  ko: { title: '경고 확인 필요', action: '알림 보기' },
  en: { title: 'Action needed', action: 'View notifications' },
};

function build(lang: Lang): Record<AlertKey, string> {
  const out: Record<string, string> = { 'alert.unknown.title': UNKNOWN[lang].title, 'alert.unknown.action': UNKNOWN[lang].action };
  for (const [code, copy] of Object.entries(ALERT_COPY[lang])) {
    out[`alert.${code}.title`] = copy.title;
    if (copy.action) out[`alert.${code}.action`] = copy.action;
  }
  return out as Record<AlertKey, string>;
}

export const ko = build('ko');
export const en: CopyOf<typeof ko> = build('en');
