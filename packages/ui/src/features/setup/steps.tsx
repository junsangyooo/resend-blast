import { useCallback, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { TokenCheck } from '@email-blast/api';
import { Field, Input } from '../../components/ui';
import { host, openExternal } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { StatusLine } from '../settings/parts';
import { ProvisionRun } from './ProvisionRun';
import { ReceiveTest } from './ReceiveTest';
import { CatchAllChoice, RulesDecisions, type RulesApplyHandle } from './Rules';
import { CloudflareTokenGuide } from './guides';
import { TokenForm } from './Token';
import { ADD_DOMAIN_URL, SETUP_PROVISION, normalizeDomain, type WizardState } from './wizard';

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
          <li>
            <span className="inline-flex flex-wrap items-center gap-x-inline">
              {t('setup.domain.needDns')}
              <button type="button" className="inline-flex items-center gap-tight font-medium text-accent-hover hover:underline" onClick={() => openExternal(ADD_DOMAIN_URL)}>
                {t('setup.domain.addOnCloudflare')}
                <ExternalLink size={12} aria-hidden />
              </button>
            </span>
          </li>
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

export function CloudflareStep({ state, onPassed, onDnsPending }: { state: WizardState; onPassed: (c: TokenCheck) => void; onDnsPending: (pending: boolean) => void }) {
  const { t } = useT();
  const domain = state.domain ?? '';
  const saved = state.accountId && state.zoneId ? t('setup.token.saved', { domain }) : null;
  return (
    <div className="flex flex-col gap-section">
      <CloudflareTokenGuide domain={domain} />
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
