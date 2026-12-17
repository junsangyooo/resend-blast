import type { LimitBar, Limits } from '@email-blast/api';
import { InfoTip } from '../../components/ui';
import { Meter } from '../../components/ui/Meter';
import { useT } from '../../lib/i18n';
import { count, dateTime } from '../../lib/format';
import { shortZone } from './form';

/** This computer's zone: reset times are shown on its clock, with the zone named (M2). */
const LOCAL_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Remaining amount per bar kind as the Worker counts it (never below zero). */
const left = (bar: LimitBar) => (bar.limit === null ? null : Math.max(0, bar.limit - bar.used));

/** Today's and this month's limit bars for the active carrier, with the cap explained in an (i). */
export function LimitBars({ limits }: { limits: Limits }) {
  const { t, lang } = useT();
  const cfDaily = limits.bars.find((b) => b.kind === 'cloudflare_daily');
  if (limits.bars.length === 0) return <p className="text-body-sm text-text-muted">{t('bulk.limit.none')}</p>;
  return (
    <ul className="flex flex-col gap-control">
      {limits.bars.map((bar) => {
        const rest = left(bar);
        return (
          <li key={bar.kind} className="flex flex-col gap-tight">
            <div className="flex items-center gap-tight text-label">
              <span className="font-medium">{t(`bulk.limit.${bar.kind}`)}</span>
              {bar.kind === 'cloudflare_cap' ? (
                <InfoTip label={t('bulk.limit.info')} align="start">
                  {[
                    cfDaily && cfDaily.limit !== null ? t('bulk.limit.info.what', { limit: count(cfDaily.limit, lang) }) : t('bulk.limit.info.whatUnknown'),
                    cfDaily && cfDaily.limit !== null
                      ? t('bulk.limit.info.today', { used: count(cfDaily.used, lang), left: count(left(cfDaily) ?? 0, lang) })
                      : null,
                    cfDaily?.fetchedAt ? t('bulk.limit.info.read', { at: dateTime(cfDaily.fetchedAt, lang) }) : t('bulk.limit.info.unread'),
                  ]
                    .filter(Boolean)
                    .join('\n')}
                </InfoTip>
              ) : null}
              {bar.kind === 'cloudflare_cap' && bar.limit !== null && bar.used > bar.limit ? (
                <span className="ml-auto text-caption font-medium text-status-warning">
                  {t('bulk.limit.over', { sent: count(bar.used, lang), cap: count(bar.limit, lang) })}
                </span>
              ) : (
                <span className="ml-auto text-caption text-text-muted">
                  {bar.limit === null
                    ? t('bulk.limit.unknown', { used: count(bar.used, lang) })
                    : t('bulk.limit.value', { used: count(bar.used, lang), limit: count(bar.limit, lang) })}
                </span>
              )}
            </div>
            <Meter label={t(`bulk.limit.${bar.kind}`)} value={bar.used} max={bar.limit} />
            <div className="flex gap-inline text-caption text-text-muted">
              {rest !== null ? <span>{t('bulk.limit.left', { n: count(rest, lang) })}</span> : null}
              {bar.resetsAt ? (
                <span className="ml-auto">{t('bulk.limit.resets', { at: dateTime(bar.resetsAt, lang, LOCAL_ZONE), zone: shortZone(LOCAL_ZONE, new Date(bar.resetsAt)) })}</span>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
