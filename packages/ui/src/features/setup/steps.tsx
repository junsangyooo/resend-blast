import { useCallback, useState, type ReactNode } from 'react';
import { ChevronRight, ExternalLink } from 'lucide-react';
import { CLOUDFLARE_PERMISSIONS, type TokenCheck } from '@email-blast/api';
import { Badge, Button, Field, Input } from '../../components/ui';
import { host, openExternal } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { StatusLine } from '../settings/parts';
import { ProvisionRun } from './ProvisionRun';
import { ReceiveTest } from './ReceiveTest';
import { CatchAllChoice, RulesDecisions, type RulesApplyHandle } from './Rules';
import { TokenForm } from './Token';
import { SETUP_PROVISION, USE_KEY, inTemplate, levelKey, normalizeDomain, optionalList, tokenTemplateUrl, type WizardState } from './wizard';

/** Numbered instruction rows (the screen shows number badges only, no 'Step'). */
export function Instructions({ items }: { items: ReactNode[] }) {
  return (
    <ol className="flex flex-col gap-control rounded-card border border-border-default p-block">
      {items.map((it, i) => (
        <li key={i} className="flex items-start gap-control">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-pill bg-bg-selected text-caption font-semibold text-accent-hover">{i + 1}</span>
          <div className="flex min-w-0 flex-1 flex-col gap-hair pt-hair text-body">{it}</div>
        </li>
      ))}
    </ol>
  );
}

// ── 1 도메인 ────────────────────────────────────────────────────────────

/** `locked`: receiving is set up for this domain; another one is added later in Settings › Domains. */
export function DomainStep({ value, onChange, tried, locked }: { value: string; onChange: (v: string) => void; tried: boolean; locked: boolean }) {
  const { t } = useT();
  const invalid = tried && normalizeDomain(value) === null;
  return (
    <div className="flex flex-col gap-section">
      <div className="flex flex-col gap-inline rounded-card bg-bg-subtle p-block">
        <span className="text-label font-medium">{t('setup.domain.need')}</span>
        <ul className="flex list-disc flex-col gap-tight pl-block text-body-sm">
          <li>{t('setup.domain.needAccount')}</li>
          <li>{t('setup.domain.needDns')}</li>
          <li>{t('setup.domain.needBrowser')}</li>
          <li>{t('setup.domain.needPayment')}</li>
        </ul>
      </div>
      <Field label={t('setup.domain.label')} hint={locked ? t('setup.domain.locked') : t('setup.domain.hint')} error={invalid ? t('setup.domain.invalid') : undefined}>
        <Input value={value} autoFocus={!locked} disabled={locked} spellCheck={false} autoComplete="off" placeholder="example.com" onChange={(e) => onChange(e.target.value)} />
      </Field>
    </div>
  );
}

// ── 2 Cloudflare 연결 ───────────────────────────────────────────────────

/** Permissions the template link cannot prefill: the person adds them in Cloudflare's token builder. */
export const MANUAL_PERMISSIONS = CLOUDFLARE_PERMISSIONS.filter((p) => !inTemplate(p));
/** Of those, the ones setup needs (the check fails without them); the rest are for one feature each. */
export const MANUAL_REQUIRED = MANUAL_PERMISSIONS.filter((p) => p.use === 'receiving');
const MANUAL_OPTIONAL = MANUAL_PERMISSIONS.filter((p) => p.use !== 'receiving');

function Permissions() {
  const { t, lang } = useT();
  return (
    <>
      {/* Always visible: missing a required one fails the check, and a new token from the link would too. */}
      {MANUAL_REQUIRED.length ? (
        <StatusLine tone="warning">{t('setup.cf.manualFact', { n: MANUAL_REQUIRED.length, list: MANUAL_REQUIRED.map((p) => p.group).join(lang === 'ko' ? ' · ' : ', ') })}</StatusLine>
      ) : null}
      {MANUAL_OPTIONAL.length ? <StatusLine tone="muted">{t('setup.cf.optionalFact', { list: optionalList(MANUAL_OPTIONAL, t, lang) })}</StatusLine> : null}
      <details className="group rounded-control text-body-sm">
        <summary className="flex cursor-pointer list-none items-center gap-tight text-label font-medium text-accent-hover">
          <ChevronRight size={14} className="transition-transform group-open:rotate-90" aria-hidden />
          {t('setup.cf.permissions', { n: CLOUDFLARE_PERMISSIONS.length })}
        </summary>
        <table className="mt-inline w-full border-collapse text-caption">
          <tbody>
            {CLOUDFLARE_PERMISSIONS.map((p) => (
              <tr key={p.group} className="border-b border-border-default last:border-b-0">
                <td className="py-tight pr-control">{p.scope === 'account' ? t('setup.permission.account') : t('setup.permission.zone')}</td>
                <td className="py-tight pr-control font-medium">{p.group}</td>
                <td className="py-tight pr-control">{t(levelKey(p.level))}</td>
                <td className="py-tight text-right">
                  {inTemplate(p) ? (
                    <span className="text-text-muted">{t('setup.cf.prefilled')}</span>
                  ) : p.use === 'receiving' ? (
                    <Badge tone="warning">{t('setup.cf.manual')}</Badge>
                  ) : (
                    <Badge>{`${t('setup.cf.optional')} · ${t(USE_KEY[p.use])}`}</Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

export function CloudflareStep({ state, onPassed, onDnsPending }: { state: WizardState; onPassed: (c: TokenCheck) => void; onDnsPending: (pending: boolean) => void }) {
  const { t } = useT();
  const domain = state.domain ?? '';
  const saved = state.accountId && state.zoneId ? t('setup.token.saved', { domain }) : null;
  return (
    <div className="flex flex-col gap-section">
      <Instructions
        items={[
          <>
            <span>{t('setup.cf.step1', { domain })}</span>
            <span className="text-body-sm text-text-muted">{t('setup.cf.step1Path')}</span>
          </>,
          <span className="flex flex-wrap items-center gap-x-control gap-y-inline">
            {t('setup.cf.step2')}
            <Button size="sm" icon={ExternalLink} onClick={() => openExternal(tokenTemplateUrl())}>
              {t('setup.cf.open')}
            </Button>
          </span>,
          <>
            <span>{MANUAL_REQUIRED.length ? t('setup.cf.step3Manual', { n: MANUAL_REQUIRED.length }) : t('setup.cf.step3')}</span>
            <Permissions />
          </>,
          <span>{t('setup.cf.step4')}</span>,
        ]}
      />
      <TokenForm domain={state.domain} onPassed={onPassed} onDnsPending={onDnsPending} connectedNote={saved} />
    </div>
  );
}

// ── 3 수신 설정 ─────────────────────────────────────────────────────────

export function ReceivingStep({ state, tokenKind, onFinished, skipReceiving, onSkipReceiving }: { state: WizardState; tokenKind: TokenCheck['tokenKind']; onFinished: (ok: boolean) => void; skipReceiving: boolean; onSkipReceiving: () => void }) {
  const { t, lang } = useT();
  const all = SETUP_PROVISION.every((s) => state.provisioned.includes(s));
  // The catch-all is replaced by the run: what it does today, and whether its addresses keep a copy, come first.
  const [copy, setCopy] = useState(true);
  const [started, setStarted] = useState(false);
  const start = useCallback(
    (signal: AbortSignal) => {
      setStarted(true);
      return host.provision(
        {
          accountId: state.accountId!,
          zoneId: state.zoneId!,
          workspaceName: '',
          language: lang,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          skipReceiving: skipReceiving || undefined,
          catchAllCopy: copy,
        },
        signal,
      );
    },
    [state.accountId, state.zoneId, lang, skipReceiving, copy],
  );
  return (
    <div className="flex flex-col gap-section">
      <p className="text-body-sm text-text-muted">{t('setup.run.lead', { domain: state.domain ?? '' })}</p>
      {!started && !skipReceiving && state.zoneId && !state.provisioned.includes('catch_all') ? <CatchAllChoice zoneId={state.zoneId} copy={copy} onCopy={setCopy} /> : null}
      <ProvisionRun
        key={skipReceiving ? 'skip' : 'full'}
        steps={SETUP_PROVISION}
        done={state.provisioned}
        start={start}
        startLabel={all || skipReceiving ? undefined : t('setup.run.start')}
        domain={state.domain ?? ''}
        accountId={state.accountId}
        tokenKind={tokenKind}
        onFinished={onFinished}
        onSkipReceiving={onSkipReceiving}
      />
      {skipReceiving ? <StatusLine tone="warning">{t('setup.run.skippedReceiving')}</StatusLine> : null}
    </div>
  );
}

// ── 4 기존 라우팅 규칙 · 5 수신 테스트 ─────────────────────────────────

export function RulesStep({ state, noReceiving, onReady, onLoadFailed }: { state: WizardState; noReceiving: boolean; onReady: (h: RulesApplyHandle | null) => void; onLoadFailed: (failed: boolean) => void }) {
  const { t } = useT();
  if (noReceiving) return <StatusLine tone="muted">{t('setup.noReceiving')}</StatusLine>;
  return (
    <div className="flex flex-col gap-section">
      <p className="text-body-sm text-text-muted">{t('setup.rules.lead')}</p>
      <RulesDecisions zoneId={state.zoneId!} domain={state.domain ?? ''} onReady={onReady} onLoadFailed={onLoadFailed} />
    </div>
  );
}

export function ReceiveTestStep({ state, noReceiving, onArrived }: { state: WizardState; noReceiving: boolean; onArrived: () => void }) {
  const { t } = useT();
  if (noReceiving) return <StatusLine tone="muted">{t('setup.noReceiving')}</StatusLine>;
  return (
    <div className="flex flex-col gap-section">
      <p className="text-body-sm text-text-muted">{t('setup.test.lead')}</p>
      <ReceiveTest zoneId={state.zoneId!} domain={state.domain ?? ''} onArrived={onArrived} />
    </div>
  );
}
