import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { ApiError, type ListSummary, type SendPreview, type SendSummary, type Template, type TemplateSummary } from '@email-blast/api';
import { purposeSubject } from '@email-blast/core/unsub-footer';
import { Button, Dialog } from '../../components/ui';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';
import { count, dateTime, zoneLabel } from '../../lib/format';
import { AutoFooter } from './AutoFooter';
import { LimitsUnknown, PlanBlocked } from './PlanBlocked';
import { toSendInput, type BulkForm, type PlanLock } from './form';

interface Props {
  open: boolean;
  onClose: () => void;
  form: BulkForm;
  /** The preview made right before opening (fresh limits and recipients). */
  preview: SendPreview;
  template: TemplateSummary | undefined;
  /** The email's HTML and text, for the line the send adds (undefined while loading). */
  content: Template | undefined;
  lists: ListSummary[];
  /** Schedule instant, or null to send now. */
  at: string | null;
  /** The schedule button text, with the zone when it differs from this computer's (same as the summary's). */
  scheduleLabel: (at: string) => string;
  /** Cloudflare: Workers Free (B1) or a plan never read. Send stays locked with the reason. */
  lock: PlanLock | null;
  /** Reads Cloudflare's limits again (the action of the limits-unknown line). */
  onRefreshLimits: () => void;
  refreshing: boolean;
  /** The Worker refused for the plan (it changed since the screen read it): read the settings again. */
  onPlanRefused: () => void;
  onStarted: (send: SendSummary) => void;
}

const SKIPS = ['suppressed', 'prior', 'duplicate', 'invalid', 'overCap'] as const;

/** Last look before starting: what goes to how many people, from whom, and when. */
export function ConfirmSend({
  open,
  onClose,
  form,
  preview,
  template,
  content,
  lists,
  at,
  scheduleLabel,
  lock,
  onRefreshLimits,
  refreshing,
  onPlanRefused,
  onStarted,
}: Props) {
  const { t, lang } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      onStarted(await api.startSend(toSendInput(form), at));
    } catch (e) {
      setError(e);
      if (planRefusal(e)) onPlanRefused();
    } finally {
      setBusy(false);
    }
  };

  const chosen = lists.filter((l) => form.listIds.includes(l.id));
  const excludedLists = lists.filter((l) => form.excludeListIds.includes(l.id) && !form.listIds.includes(l.id));
  const skipped = SKIPS.filter((k) => preview.skipped[k] > 0);
  const purpose = form.purpose || null;
  const after = preview.remainingToday === null ? null : Math.max(0, preview.remainingToday - preview.willSend);
  const blankName = preview.warnings.includes('blank_name');
  const people = count(preview.willSend, lang);
  const when = at ? `${dateTime(at, lang, form.timezone)} · ${zoneLabel(form.timezone, new Date(at))}` : t('bulk.confirm.now');

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title={at ? t('bulk.confirm.titleLater') : t('bulk.confirm.title')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={lock !== null || !purpose} onClick={() => void start()}>
            {at ? scheduleLabel(at) : t('bulk.submit.now', { n: people })}
          </Button>
        </>
      }
    >
      <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-block gap-y-inline text-body-sm">
        <Row label={t('bulk.confirm.email')}>
          <span className="block truncate font-medium" title={template?.name}>
            {template?.name}
          </span>
          <span className="block truncate text-text-muted" title={template?.subject}>
            {template && purpose ? purposeSubject(template.subject, purpose) : template?.subject}
          </span>
        </Row>
        {purpose ? <Row label={t('bulk.confirm.purpose')}>{t(`bulk.purpose.${purpose}`)}</Row> : null}
        <Row label={t('bulk.confirm.from')}>
          <span className="block truncate">{form.fromName.trim() ? `${form.fromName.trim()} <${form.from}>` : form.from}</span>
        </Row>
        <Row label={t('bulk.confirm.lists')}>
          <span className="block truncate" title={chosen.map((l) => l.name).join(', ')}>
            {chosen.map((l) => l.name).join(' · ')}
          </span>
        </Row>
        {excludedLists.length ? (
          <Row label={t('bulk.confirm.excludeLists')}>
            <span className="block truncate text-text-muted" title={excludedLists.map((l) => l.name).join(', ')}>
              {excludedLists.map((l) => l.name).join(' · ')}
            </span>
          </Row>
        ) : null}
        <Row label={t('bulk.confirm.willSend')}>
          <span className="text-heading-2 font-semibold">{t('bulk.count.people', { n: people })}</span>
        </Row>
        {skipped.length ? (
          <Row label={t('bulk.confirm.skipped')}>
            <span className="text-text-muted">
              {skipped.map((k) => `${t(`bulk.count.${k}`)} ${count(preview.skipped[k], lang)}`).join(' · ')}
            </span>
          </Row>
        ) : null}
        {after !== null ? <Row label={t('bulk.confirm.after')}>{t('bulk.count.mails', { n: count(after, lang) })}</Row> : null}
        {preview.flagged.length ? (
          <Row label={t('bulk.confirm.flagged')}>
            <span className="text-text-muted">{t('bulk.confirm.flaggedValue', { n: count(preview.flagged.length, lang) })}</span>
          </Row>
        ) : null}
        <Row label={t('bulk.confirm.when')}>{when}</Row>
        {preview.mode === 'cloudflare' && form.transactional ? (
          <Row label="Cloudflare">
            <span className="text-text-muted">{t('bulk.confirm.transactional')}</span>
          </Row>
        ) : null}
      </dl>
      {purpose ? <AutoFooter purpose={purpose} template={content} className="mt-block" /> : null}
      {blankName ? (
        <p className="mt-control flex items-start gap-inline text-body-sm text-status-warning">
          <AlertTriangle size={16} strokeWidth={1.75} className="mt-[2px] shrink-0" aria-hidden />
          {t('bulk.warning.blank_name')}
        </p>
      ) : null}
      {lock ? <div className="mt-control">{lock === 'plan' ? <PlanBlocked /> : <LimitsUnknown onRefresh={onRefreshLimits} refreshing={refreshing} />}</div> : null}
      {/* A plan refusal is said once: by the lock line above, once the settings show it. */}
      {error && !(lock && planRefusal(error)) ? (
        <p role="alert" className="mt-block text-body-sm text-status-error">
          {error instanceof ApiError && error.code === 'conflict' ? t('bulk.error.duplicate') : `${t('bulk.error.failed')} · ${t(errorKey(error))}`}
        </p>
      ) : null}
    </Dialog>
  );
}

/** The Worker's refusals for the Cloudflare plan (POST /sends): Workers Free, or limits never read. */
const planRefusal = (e: unknown) => e instanceof ApiError && (e.alert === 'cf_paid_required' || e.alert === 'cloudflare_limits_unknown');

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-text-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}
