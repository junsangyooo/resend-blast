import { useCallback, useEffect, useRef, useState } from 'react';
import { Circle, CircleAlert, CircleCheck, ExternalLink } from 'lucide-react';
import type { ProvisionEvent, ProvisionStep, TokenCheck } from '@email-blast/api';
import { Button, Spinner, cx } from '../../components/ui';
import { openExternal } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';
import { useSession } from '../../app/session';
import { CopyButton, StatusLine } from '../settings/parts';
import { applyEvent, diagnostics, dnsRecordsUrl, finishRun, levelKey, provisionFailure, receivingOk, runOk, startRun, tokenListUrl, type RowStatus, type RunState } from './wizard';

type Stream = (signal: AbortSignal) => AsyncIterable<ProvisionEvent>;

export interface ProvisionRunProps {
  steps: readonly ProvisionStep[];
  /** Steps that may not appear in the stream (domain add: `sending`). */
  optional?: readonly ProvisionStep[];
  /** Already finished (resumed setup): shown done before the run. */
  done?: readonly ProvisionStep[];
  start: Stream;
  /** Label of the button that starts the first run; absent = start on mount. */
  startLabel?: string;
  /** The start button stays off (something must change first, e.g. another service's MX records). */
  startDisabled?: boolean;
  domain: string;
  accountId: string | null;
  tokenKind?: TokenCheck['tokenKind'];
  onFinished: (ok: boolean) => void;
  /** Setup only: finish without receiving after `cf_mx_external` (the other mail service keeps working). */
  onSkipReceiving?: () => void;
  /** `onFinished(true)` also when only an optional step failed (receiving works; that row keeps its fix). */
  optionalMayFail?: boolean;
}

const ICON: Record<RowStatus, { icon: typeof Circle | null; cls: string }> = {
  pending: { icon: Circle, cls: 'text-border-default' },
  running: { icon: null, cls: 'text-accent-default' },
  done: { icon: CircleCheck, cls: 'text-status-success' },
  skipped: { icon: CircleCheck, cls: 'text-text-muted' },
  failed: { icon: CircleAlert, cls: 'text-status-error' },
};

/** What a finished row shows under its name: database name, workers.dev URL (code), or the forward the catch-all replaced. */
function detail(step: ProvisionStep, params: Record<string, string | number>): { code: string } | { text: { key: 'setup.run.catchAllReplaced' | 'setup.run.catchAllCopied' | 'setup.run.workerNewer'; to: string } } | null {
  if (step === 'workers_dev' && params.url) return { code: String(params.url) };
  // Another device deployed a newer Worker: this one was left in place.
  if (step === 'worker' && Number(params.newer)) return { text: { key: 'setup.run.workerNewer', to: String(params.version) } };
  if ((step === 'd1' || step === 'r2') && params.name) return { code: String(params.name) };
  if (step === 'catch_all' && params.replaced) return { text: { key: Number(params.copied) ? 'setup.run.catchAllCopied' : 'setup.run.catchAllReplaced', to: String(params.replaced) } };
  return null;
}

/**
 * Runs a provisioning stream and shows it as rows. A failure stops at its row with the fixed phrase, the fix
 * (dashboard link, token edit, DNS records) and "재시도": a rerun skips what already exists.
 */
export function ProvisionRun({ steps, optional = [], done = [], start, startLabel, startDisabled = false, domain, accountId, tokenKind = null, onFinished, onSkipReceiving, optionalMayFail = false }: ProvisionRunProps) {
  const { t, tAny } = useT();
  const { config } = useSession();
  const [run, setRun] = useState<RunState>(() => startRun(steps, done));
  const [running, setRunning] = useState(false);
  const [callError, setCallError] = useState<unknown>(null);
  const abort = useRef<AbortController | null>(null);
  const finished = useRef(onFinished);
  finished.current = onFinished;

  const go = useCallback(async () => {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    setCallError(null);
    let state = startRun(steps, done);
    setRun(state);
    try {
      for await (const e of start(ctrl.signal)) {
        state = applyEvent(state, e);
        setRun(state);
      }
      state = finishRun(state, optional);
      setRun(state);
      finished.current(optionalMayFail ? receivingOk(state, optional) : runOk(state));
    } catch (e) {
      if (ctrl.signal.aborted) return;
      setCallError(e);
      finished.current(false);
    } finally {
      if (!ctrl.signal.aborted) setRunning(false);
    }
    // steps/done/optional are fixed for one mounted run.
  }, [start]);

  useEffect(() => {
    if (!startLabel) void go();
    return () => abort.current?.abort();
  }, []);

  const failure = run.failure;
  const f = failure ? provisionFailure(failure) : null;
  const started = running || run.finished || callError !== null;
  const retry = (
    <Button size="sm" onClick={() => void go()} disabled={running}>
      {t('common.retry')}
    </Button>
  );

  return (
    <div className="flex flex-col gap-block">
      <ol className="flex flex-col rounded-card border border-border-default" aria-busy={running}>
        {run.rows.map((r) => {
          const { icon: Icon, cls } = ICON[r.status];
          const extra = r.status === 'done' || r.status === 'skipped' ? detail(r.step, r.params) : null;
          return (
            <li key={r.step} className="flex min-h-11 items-center gap-control border-b border-border-default px-block py-inline last:border-b-0">
              <span className={cx('flex size-5 shrink-0 items-center justify-center', cls)}>{Icon ? <Icon size={18} strokeWidth={1.75} aria-hidden /> : <Spinner />}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={cx('text-body-sm', r.status === 'pending' && 'text-text-muted')}>{tAny(`setup.run.step.${r.step}`, 'setup.run.step.unknown', { step: r.step })}</span>
                {extra && 'code' in extra ? <span className="truncate font-code text-caption text-text-muted">{extra.code}</span> : null}
                {extra && 'text' in extra ? <span className="text-caption break-all text-text-muted">{t(extra.text.key, { to: extra.text.to })}</span> : null}
              </span>
              <span className={cx('shrink-0 text-caption', r.status === 'failed' ? 'text-status-error' : 'text-text-muted')}>{t(`setup.run.status.${r.status}`)}</span>
            </li>
          );
        })}
      </ol>

      {!started && startLabel ? (
        <div>
          <Button onClick={() => void go()} disabled={startDisabled}>
            {startLabel}
          </Button>
        </div>
      ) : null}

      {failure && f ? (
        <div className="flex flex-col gap-inline rounded-card border border-status-error/40 p-block">
          <StatusLine tone="error">{t(f.key, { ...f.vars, level: t(levelKey(String(f.vars.level))), domain: String(f.vars.domain || domain) })}</StatusLine>
          {f.fix === 'r2' ? <p className="text-caption text-text-muted">{t('setup.r2.payment')}</p> : null}
          {f.fix === 'mx' ? <p className="text-caption text-text-muted">{t('setup.run.mxFact')}</p> : null}
          {f.fix === 'token' ? <p className="text-caption text-text-muted">{t('setup.run.permissionFact')}</p> : null}
          <div className="flex flex-wrap gap-inline">
            {f.fix === 'r2' && failure.params?.url ? (
              <Button size="sm" icon={ExternalLink} onClick={() => openExternal(String(failure.params!.url))}>
                {t('setup.r2.open')}
              </Button>
            ) : null}
            {f.fix === 'token' ? (
              <Button size="sm" icon={ExternalLink} onClick={() => openExternal(tokenListUrl(tokenKind))}>
                {t('setup.run.editToken')}
              </Button>
            ) : null}
            {f.fix === 'mx' || f.fix === 'records' ? (
              <Button size="sm" icon={ExternalLink} onClick={() => openExternal(dnsRecordsUrl(accountId, domain))}>
                {t('setup.run.openDns')}
              </Button>
            ) : null}
            {retry}
            {f.fix === 'mx' && onSkipReceiving ? (
              <Button size="sm" onClick={onSkipReceiving} disabled={running}>
                {t('setup.run.skipReceiving')}
              </Button>
            ) : null}
            <CopyButton label={t('setup.diagnostics.copy')} text={diagnostics(failure, config)} />
          </div>
        </div>
      ) : null}

      {callError ? (
        <StatusLine tone="error" action={retry}>
          {t('setup.run.failed')} · {t(errorKey(callError))}
        </StatusLine>
      ) : null}

      {runOk(run) ? <StatusLine tone="success">{t('setup.run.done', { domain })}</StatusLine> : null}
    </div>
  );
}
