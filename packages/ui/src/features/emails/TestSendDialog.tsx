import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { MailPurpose } from '@email-blast/api';
import { purposeSubject } from '@email-blast/core/unsub-footer';
import { Button, Dialog, Field, Input, RadioCards, Select, Skeleton, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { count } from '../../lib/format';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { AutoFooter } from '../bulk/AutoFooter';
import { ProblemLine } from '../compose';
import { isAddress } from '../compose/model';
import { useMailMeta } from '../mail/mailbox';
import { brokenImages, loadableImages } from './html';

/** Images tried at most (a long newsletter still opens the dialog quickly). */
const PROBE_MAX = 60;

interface Props {
  open: boolean;
  onClose: () => void;
  /** The template to send; `prepare` saves unsaved changes first and returns the id to use. */
  prepare: () => Promise<string>;
  name: string;
  /** The email as saved: the subject and bodies the send's purpose then adds to (undefined while loading). */
  subject: string | undefined;
  content: { html: string; text: string } | undefined;
}

/** One copy of the email to an address (counts against the day's sending limit), as a send of the chosen type carries it. */
export function TestSendDialog({ open, onClose, prepare, name, subject, content }: Props) {
  const { t, lang } = useT();
  const toast = useToast();
  const { settings } = useMailMeta();
  const senders = useQuery(open ? () => api.senders() : null, [open]);
  const [to, setTo] = useState('');
  const [from, setFrom] = useState('');
  const [purpose, setPurpose] = useState<MailPurpose | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [tried, setTried] = useState(false);
  const broken = useBrokenImages(content?.html ?? '', open);

  // Cloudflare Email Sending is for transactional mail only: advertising goes through Resend.
  const adBlocked = settings.data?.sending.mode === 'cloudflare';
  const usable = (senders.data ?? []).filter((s) => s.canSend);
  useEffect(() => {
    if (from || !usable.length) return;
    const preferred = settings.data?.sending.defaultFrom;
    setFrom(usable.find((s) => s.address === preferred)?.address ?? usable[0]!.address);
  }, [senders.data, from, settings.data]); // `usable` comes from senders.data
  useEffect(() => {
    if (open) {
      setError(null);
      setTried(false);
    }
  }, [open]);
  useEffect(() => {
    if (adBlocked && purpose === 'ad') setPurpose(null);
  }, [adBlocked, purpose]);

  const address = to.trim().toLowerCase();
  const badTo = !isAddress(address);
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    setTried(true);
    if (badTo || !from || !purpose) return;
    setBusy(true);
    setError(null);
    try {
      const id = await prepare();
      await api.testTemplate(id, address, from, purpose);
      toast({ tone: 'success', message: t('emails.test.sent', { to: address }) });
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title={t('emails.test.title')}
      description={t('emails.test.description', { name })}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => send()} loading={busy} disabled={!usable.length}>
            {t('emails.test.send')}
          </Button>
        </>
      }
    >
      <form onSubmit={send} className="flex flex-col gap-block">
        <Field label={t('emails.test.to')} error={tried && badTo ? t('emails.test.toInvalid') : undefined} required>
          <Input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder={t('emails.test.toPlaceholder')} autoFocus />
        </Field>
        <Field label={t('compose.from')}>
          {senders.data === undefined ? (
            senders.error ? (
              <ProblemLine title={t('compose.sendersFailed')} error={senders.error} onRetry={senders.retry} />
            ) : (
              <Skeleton className="h-[38px] w-full" />
            )
          ) : usable.length ? (
            <Select value={from} onChange={(e) => setFrom(e.target.value)}>
              {usable.map((s) => (
                <option key={s.address} value={s.address}>
                  {s.name ? `${s.name} <${s.address}>` : s.address}
                </option>
              ))}
            </Select>
          ) : (
            <p className="flex flex-wrap items-center gap-inline text-body-sm text-status-warning">
              {t('compose.fromNoSending')}
              <Link to={paths.settings('sending')} className="font-medium text-accent-hover hover:underline">
                {t('settings.link.sending')}
              </Link>
            </p>
          )}
        </Field>
        <fieldset className="flex flex-col gap-tight">
          <legend className="pb-tight text-label font-medium">{t('emails.test.purpose')}</legend>
          <RadioCards<MailPurpose>
            size="sm"
            label={t('emails.test.purpose')}
            value={purpose}
            onChange={setPurpose}
            disabled={busy}
            items={[
              { value: 'notice', title: t('emails.test.purpose.notice'), description: t('emails.test.purpose.noticeHint') },
              { value: 'ad', title: t('emails.test.purpose.ad'), description: t('emails.test.purpose.adHint'), disabled: adBlocked },
            ]}
          />
          {adBlocked ? (
            <p className="flex flex-wrap items-center gap-inline text-caption text-text-muted">
              {t('emails.test.purpose.adNeedsResend')}
              <Link to={paths.settings('sending')} className="font-medium text-accent-hover hover:underline">
                {t('settings.link.sending')}
              </Link>
            </p>
          ) : null}
          {tried && !purpose ? (
            <p role="alert" className="text-caption text-status-error">
              {t('emails.test.purpose.missing')}
            </p>
          ) : null}
        </fieldset>
        {purpose && subject !== undefined ? (
          <div className="flex flex-col gap-tight">
            <p className="truncate text-caption text-text-muted" title={purposeSubject(subject, purpose)}>
              {t('emails.test.subjectSent', { subject: purposeSubject(subject, purpose) })}
            </p>
            <AutoFooter purpose={purpose} template={content} />
          </div>
        ) : null}
        {broken ? <p className="text-body-sm text-status-warning">{t('emails.test.brokenImages', { n: count(broken, lang) })}</p> : null}
        {error ? <ProblemLine title={t('emails.test.failed')} error={error} /> : null}
      </form>
    </Dialog>
  );
}

/**
 * How many images of the email will not show: sources no mail app can load (missing, relative, `file:`) plus the
 * web and data images that fail to load now (tried while the dialog is open, like the preview loads them).
 */
function useBrokenImages(html: string, active: boolean): number {
  const fixed = useMemo(() => (active ? brokenImages(html).length : 0), [html, active]);
  const [failed, setFailed] = useState(0);
  useEffect(() => {
    setFailed(0);
    if (!active || typeof Image === 'undefined') return;
    const bad = new Set<string>();
    const probes = loadableImages(html)
      .slice(0, PROBE_MAX)
      .map((src) => {
        const img = new Image();
        img.onerror = () => {
          bad.add(src);
          setFailed(bad.size);
        };
        img.src = src;
        return img;
      });
    return () => {
      for (const img of probes) img.onerror = null;
    };
  }, [html, active]);
  return fixed + failed;
}
