import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import type { SetupState, TokenCheck } from '@email-blast/api';
import { Button, ErrorState, InfoTip, Select, Spinner, cx } from '../../components/ui';
import { host } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT, type Key, type Lang } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { useSession } from '../../app/session';
import { SettingsProvider, useSettingsData } from '../settings/data';
import { AiStep, AlertsStep, DoneStep, SendingStep } from './optional';
import type { RulesApplyHandle } from './Rules';
import { CloudflareStep, DomainStep, ReceiveTestStep, ReceivingStep, RulesStep } from './steps';
import {
  OPTIONAL,
  REQUIRED,
  SETUP_PROVISION,
  STEPS,
  advance,
  normalizeDomain,
  optionalSet,
  progressOf,
  reachable,
  resume,
  skip,
  stepMark,
  stepNumber,
  toSaved,
  type StepId,
  type WizardState,
} from './wizard';

const NAME: Record<StepId, Key> = {
  domain: 'setup.step.domain',
  cloudflare: 'setup.step.cloudflare',
  receiving: 'setup.step.receiving',
  rules: 'setup.step.rules',
  receiveTest: 'setup.step.receiveTest',
  sending: 'setup.step.sending',
  ai: 'setup.step.ai',
  alerts: 'setup.step.alerts',
  done: 'setup.step.done',
};

/** Why "다음" is off on a step (shown next to it). The domain step keeps it on and shows the field's error instead. */
const LOCKED: Partial<Record<StepId, Key>> = {
  cloudflare: 'setup.locked.cloudflare',
  receiving: 'setup.locked.receiving',
  rules: 'setup.locked.rules',
  receiveTest: 'setup.locked.receiveTest',
};

/** /setup: loads saved progress, then the wizard resumes where it stopped. */
export function SetupPage() {
  const { t } = useT();
  const saved = useQuery(() => host.setupState(), []);
  if (saved.data === undefined) {
    return (
      <div className="flex h-full flex-col">
        <Head />
        <main className="flex flex-1 items-center justify-center">
          {saved.error ? (
            <ErrorState title={t('setup.loadFailed')} error={saved.error} onRetry={saved.retry} />
          ) : (
            <span className="flex items-center gap-inline text-body-sm text-text-muted" aria-busy="true">
              <Spinner />
              {t('common.loading')}
            </span>
          )}
        </main>
      </div>
    );
  }
  return <Wizard saved={saved.data} />;
}

type SaveFeedback = { state: 'idle' | 'saving' | 'saved' } | { state: 'failed'; error: unknown };

function Wizard({ saved }: { saved: SetupState | null }) {
  const { t, lang, setLang } = useT();
  const { config, reload } = useSession();
  const navigate = useNavigate();
  const [s, setS] = useState<WizardState>(() => resume(saved));
  const [domainText, setDomainText] = useState(s.domain ?? '');
  const [domainTried, setDomainTried] = useState(false);
  const [check, setCheck] = useState<TokenCheck | null>(null);
  const [runOk, setRunOk] = useState(() => SETUP_PROVISION.every((p) => s.provisioned.includes(p)));
  // Remembered by the host: a relaunch after "수신 없이 계속" does not ask for rules or a test that cannot arrive.
  const [skipReceiving, setSkipReceiving] = useState(saved?.skipReceiving === true);
  const [dnsPending, setDnsPending] = useState(false);
  const [rules, setRules] = useState<RulesApplyHandle | null>(null);
  const [rulesFailed, setRulesFailed] = useState(false);
  const [applying, setApplying] = useState(false);
  const [arrived, setArrived] = useState(false);
  const [save, setSave] = useState<SaveFeedback>({ state: 'idle' });
  const [finishing, setFinishing] = useState(false);
  /** Where the app opens once setup is finished (the inbox, or a Settings section from the done screen). */
  const [finished, setFinished] = useState<string | null>(null);
  const [finishError, setFinishError] = useState<unknown>(null);
  const noReceiving = skipReceiving && runOk;
  const provisioned = runOk;

  useEffect(() => {
    if (finished && config.configured) navigate(finished, { replace: true });
  }, [finished, config.configured, navigate]);

  // Each step reached is saved as it is reached (quietly; "나중에 계속" is still there): quitting without saving
  // must not send a relaunch back to step 2 and run provisioning again. Never on the done step, which
  // finishing removes (a late save would bring the wizard back).
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    if (s.step === 'domain' || s.step === 'done') return;
    host.saveSetupState(toSaved(s)).catch(() => undefined);
    // Only a step change saves; the facts it carries are those of that moment.
  }, [s.step]);

  const go = (step: StepId) => {
    setS((p) => ({ ...p, step }));
    setSave({ state: 'idle' });
  };
  const next = () => {
    setS(advance);
    setSave({ state: 'idle' });
  };
  const skipStep = () => {
    setS(skip);
    setSave({ state: 'idle' });
  };
  const finish = async (to: string) => {
    setFinishing(true);
    setFinishError(null);
    try {
      await host.finishSetup();
      setFinished(to);
      reload();
    } catch (e) {
      setFinishError(e);
      setFinishing(false);
    }
  };

  const canNext: Record<StepId, boolean> = {
    domain: normalizeDomain(domainText) !== null,
    cloudflare: !!(s.accountId && s.zoneId),
    receiving: runOk,
    rules: noReceiving || rules !== null,
    receiveTest: noReceiving || arrived,
    sending: true,
    ai: true,
    alerts: true,
    done: !finishing,
  };

  const onNext = async () => {
    if (s.step === 'domain') {
      setDomainTried(true);
      const d = normalizeDomain(domainText);
      if (!d) return;
      setDomainText(d);
      // Another domain before provisioning: the token check runs again for its account.
      setS((p) => (p.domain === d ? advance(p) : advance({ ...p, domain: d, accountId: null, zoneId: null, completed: [] })));
      setSave({ state: 'idle' });
      return;
    }
    if (!canNext[s.step]) return;
    if (s.step === 'rules' && !noReceiving && rules) {
      setApplying(true);
      const ok = await rules.apply();
      setApplying(false);
      if (!ok) return;
    }
    if (s.step === 'done') {
      await finish(paths.mail());
      return;
    }
    next();
  };

  const saveLater = async () => {
    setSave({ state: 'saving' });
    const domain = s.step === 'domain' ? (normalizeDomain(domainText) ?? s.domain) : s.domain;
    try {
      await host.saveSetupState(toSaved({ ...s, domain }));
      setSave({ state: 'saved' });
      // Receiving already works: go use the app (once the session knows the Worker is there); the next launch
      // opens the wizard at this step.
      if (runOk) {
        setFinished(paths.mail());
        reload();
      }
    } catch (e) {
      setSave({ state: 'failed', error: e });
    }
  };

  const onPassed = useCallback((c: TokenCheck) => {
    setCheck(c);
    setS((p) => ({ ...p, accountId: c.accountId, zoneId: c.zoneId }));
  }, []);
  const onRules = useCallback((h: RulesApplyHandle | null) => setRules(h), []);
  const onRulesFailed = useCallback((failed: boolean) => setRulesFailed(failed), []);
  const onDnsPending = useCallback((pending: boolean) => setDnsPending(pending), []);
  const onArrived = useCallback(() => setArrived(true), []);

  const index = STEPS.indexOf(s.step);
  const nextStep = STEPS[index + 1];
  const progress = progressOf(s.step);

  let body: ReactNode;
  switch (s.step) {
    case 'domain':
      body = <DomainStep value={domainText} onChange={setDomainText} tried={domainTried} locked={provisioned} />;
      break;
    case 'cloudflare':
      body = <CloudflareStep state={s} onPassed={onPassed} onDnsPending={onDnsPending} />;
      break;
    case 'receiving':
      body = (
        <ReceivingStep
          state={s}
          tokenKind={check?.tokenKind ?? null}
          skipReceiving={skipReceiving}
          onSkipReceiving={() => {
            setRunOk(false);
            setSkipReceiving(true);
          }}
          onFinished={setRunOk}
        />
      );
      break;
    case 'rules':
      body = <RulesStep state={s} noReceiving={noReceiving} onReady={onRules} onLoadFailed={onRulesFailed} />;
      break;
    case 'receiveTest':
      body = <ReceiveTestStep state={s} noReceiving={noReceiving} onArrived={onArrived} />;
      break;
    case 'sending':
      body = <SendingStep state={s} />;
      break;
    case 'ai':
      body = <AiStep />;
      break;
    case 'alerts':
      body = <AlertsStep />;
      break;
    case 'done':
      body = <DoneStep state={s} tested={arrived} noReceiving={noReceiving} finishError={finishError} busy={finishing} onOpen={(to) => void finish(to)} />;
      break;
  }

  // Why "다음" is off, with the cause when the step knows it (DNS still elsewhere, rules failed to load).
  const locked = canNext[s.step]
    ? undefined
    : s.step === 'cloudflare' && dnsPending
      ? 'setup.locked.nameServers'
      : s.step === 'rules' && rulesFailed
        ? 'setup.locked.rulesFailed'
        : LOCKED[s.step];
  const nextLabel = s.step === 'done' ? t('setup.done.open') : t('setup.next', { step: t(NAME[nextStep]) });

  return (
    <div className="flex h-full flex-col">
      <Head progress={progress ? t(progress.key, progress.vars) : null}>
          {save.state === 'saved' ? (
            <span role="status" className="flex items-center gap-tight text-caption text-status-success">
              <Check size={14} aria-hidden />
              {t('setup.saved')}
            </span>
          ) : save.state === 'failed' ? (
            <span role="alert" className="text-caption text-status-error">
              {t('setup.saveFailed')} · {t(errorKey(save.error))}
            </span>
          ) : null}
          <Select size="sm" aria-label={t('setup.language')} value={lang} onChange={(e) => setLang(e.target.value as Lang)} className="w-[112px]">
            <option value="ko">한국어</option>
            <option value="en">English</option>
          </Select>
          {s.step !== 'done' ? (
            <Button size="sm" onClick={() => void saveLater()} loading={save.state === 'saving'}>
              {t('setup.saveLater')}
            </Button>
          ) : null}
      </Head>

      {/* Settings and connections load once the Worker exists: the optional steps and their marks in the list read them. */}
      <SettingsProvider off={!provisioned}>
        <div className="flex min-h-0 flex-1">
          <nav aria-label={t('setup.steps')} className="flex w-[280px] shrink-0 flex-col gap-section overflow-y-auto border-r border-border-default bg-bg-subtle px-block py-section">
            <StepGroup title={t('setup.group.required')} steps={REQUIRED} s={s} onPick={go} />
            <StepGroup title={t('setup.group.optional')} steps={OPTIONAL} s={s} onPick={go} />
          </nav>

          <main className="flex min-w-0 flex-1 flex-col">
            {/* Both reserve the scrollbar's width, so the footer stays in line with a scrolling body. */}
            <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
              <div className="mx-auto flex max-w-[720px] flex-col gap-section px-section py-section">
                <h2 className="flex items-center gap-inline text-heading-1 font-semibold">
                  {t(NAME[s.step])}
                  {s.step === 'rules' ? (
                    <InfoTip label={t('setup.rules.infoLabel')} align="start">
                      {t('setup.rules.info')}
                    </InfoTip>
                  ) : null}
                </h2>
                {body}
              </div>
            </div>
            <footer className="shrink-0 overflow-hidden border-t border-border-default py-control [scrollbar-gutter:stable]">
              <div className="mx-auto flex max-w-[720px] items-center gap-control px-section">
                {index > 0 && s.step !== 'done' ? (
                  <Button icon={ArrowLeft} onClick={() => go(STEPS[index - 1])} disabled={applying}>
                    {t('setup.back')}
                  </Button>
                ) : null}
                <span className="ml-auto text-caption text-text-muted">{locked ? t(locked) : null}</span>
                {s.step === 'receiveTest' && !arrived && !noReceiving ? <Button onClick={skipStep}>{t('setup.skip')}</Button> : null}
                <Button variant="primary" onClick={() => void onNext()} disabled={s.step !== 'domain' && !canNext[s.step]} loading={applying || finishing}>
                  {nextLabel}
                  {s.step !== 'done' ? <ArrowRight size={16} aria-hidden /> : null}
                </Button>
              </div>
            </footer>
          </main>
        </div>
      </SettingsProvider>
    </div>
  );
}

/** Top bar: app name, the title (the screen's h1) and progress; `children` sit on the right. */
function Head({ progress = null, children }: { progress?: string | null; children?: ReactNode }) {
  const { t } = useT();
  return (
    <header className="flex h-14 shrink-0 items-center gap-control border-b border-border-default px-section">
      <span className="text-label font-semibold text-text-muted">Email Blast</span>
      <h1 className="text-heading-2 font-semibold">{t('setup.title')}</h1>
      {progress ? <span className="text-body-sm text-text-muted">{progress}</span> : null}
      {children ? <div className="ml-auto flex items-center gap-control">{children}</div> : null}
    </header>
  );
}

const MARK: Record<'skipped' | 'notSet', Key> = { skipped: 'setup.stepSkipped', notSet: 'setup.stepNotSet' };

function StepGroup({ title, steps, s, onPick }: { title: string; steps: readonly StepId[]; s: WizardState; onPick: (step: StepId) => void }) {
  const { t } = useT();
  const { settings, connections } = useSettingsData();
  return (
    <div className="flex flex-col gap-tight">
      <span className="px-inline pb-tight text-caption font-medium text-text-muted">{title}</span>
      <ol className="flex flex-col gap-hair">
        {steps.map((step) => {
          const n = stepNumber(step);
          const current = s.step === step;
          const mark = stepMark(s, step, optionalSet(step, settings.data, connections.data));
          const done = mark === 'done';
          const open = reachable(s, step);
          return (
            <li key={step}>
              <button
                type="button"
                disabled={!open}
                aria-current={current ? 'step' : undefined}
                onClick={() => onPick(step)}
                className={cx(
                  'flex w-full items-start gap-control rounded-control px-inline py-inline text-left',
                  current ? 'bg-bg-default shadow-[inset_0_0_0_1px_var(--color-border-default)]' : open && 'hover:bg-bg-default/70',
                  !open && 'cursor-default',
                )}
              >
                <span
                  className={cx(
                    'mt-hair flex size-6 shrink-0 items-center justify-center rounded-pill text-caption font-semibold',
                    done ? 'bg-status-success text-text-inverse' : current ? 'bg-accent-default text-text-inverse' : 'border border-border-default bg-bg-default text-text-muted',
                  )}
                >
                  {done ? <Check size={14} strokeWidth={2.5} aria-label={t('setup.stepDone')} /> : n}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className={cx('text-label', current ? 'font-semibold text-text-primary' : open ? 'text-text-primary' : 'text-text-muted')}>{t(NAME[step])}</span>
                  {step === 'domain' && s.domain ? <span className="truncate text-caption text-text-muted">{s.domain}</span> : null}
                  {mark === 'skipped' || mark === 'notSet' ? <span className="text-caption text-status-warning">{t(MARK[mark])}</span> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

