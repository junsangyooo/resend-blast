import { useEffect, useRef, useState } from 'react';
import { ExternalLink, KeyRound, RefreshCw } from 'lucide-react';
import type { TokenCheck } from '@email-blast/api';
import { StepGuide, type GuideStep } from '../../components/StepGuide';
import { Button, Field, Input, Select } from '../../components/ui';
import { host, openExternal } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';
import { CopyButton, StatusLine } from '../settings/parts';
import { useSession } from '../../app/session';
import { DomainMoveGuide } from './guides';
import { ADD_DOMAIN_URL, TOKEN_PROBLEM, levelKey, optionalList, optionalMissing, permissionList, stepNumber, tokenListUrl, tokenTemplateUrl, zoneNotice } from './wizard';

export interface TokenFormProps {
  /** The setup domain: picks the account that holds it. null = the token's only account, or ask. */
  domain: string | null;
  /** A check that passed and was stored by the host. */
  onPassed: (check: TokenCheck) => void;
  /** Shown as already connected (resumed setup: the host holds the token). */
  connectedNote?: string | null;
  /** The token passed but the domain's DNS is not active on Cloudflare yet (name servers still elsewhere). */
  onDnsPending?: (pending: boolean) => void;
}

/**
 * Paste a Cloudflare API token and check it. Every TokenProblem has its phrase and fix: edit the token (missing
 * permissions), new token (template link), retry, or the account picker when the token reaches several accounts.
 */
export function TokenForm({ domain, onPassed, connectedNote, onDnsPending }: TokenFormProps) {
  const { t } = useT();
  const { config } = useSession();
  const [token, setToken] = useState('');
  const [accountId, setAccountId] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TokenCheck | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  const check = async (pickedAccount = accountId) => {
    if (!token.trim() || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const r = await host.checkToken({ token: token.trim(), domain, accountId: pickedAccount || null });
      setResult(r);
      if (r.ok && zoneNotice(r) !== 'dns_outside') onPassed(r);
    } catch (e) {
      setResult(null);
      setFailure(e);
    } finally {
      setBusy(false);
    }
  };

  const newToken = (
    <Button size="sm" icon={ExternalLink} onClick={() => openExternal(tokenTemplateUrl())}>
      {t('setup.token.newToken')}
    </Button>
  );
  // The value stays the same after an edit: "연결 확인" again, no new paste.
  const editToken = (
    <Button size="sm" icon={ExternalLink} onClick={() => openExternal(tokenListUrl(result?.tokenKind ?? null))}>
      {t('setup.run.editToken')}
    </Button>
  );
  const retry = (
    <Button size="sm" onClick={() => void check()}>
      {t('common.retry')}
    </Button>
  );
  const r2Missing = result?.r2Enabled === false && !!result.r2Url;
  const r2Step: GuideStep | null = r2Missing ? { text: t('setup.r2.step.open'), fact: t('setup.r2.step.openFact'), link: { label: t('setup.r2.open'), url: result!.r2Url } } : null;
  // A fix done in Cloudflare keeps the same token value: check it again, no new paste.
  const recheck = (
    <span>
      <Button size="sm" icon={RefreshCw} onClick={() => void check()} loading={busy}>
        {t('setup.token.recheck')}
      </Button>
    </span>
  );

  const problem = result && !result.ok && result.problem ? TOKEN_PROBLEM[result.problem] : null;
  const missing = result ? permissionList(result.missing.map((m) => `${m.group} ${t(levelKey(m.level))}`)) : '';
  const optional = result ? optionalMissing(result) : [];
  const notice = result?.ok ? zoneNotice(result) : null;
  const zone = result?.zones.find((z) => z.id === result.zoneId);
  const dnsPending = notice === 'dns_outside';
  const pendingRef = useRef(onDnsPending);
  pendingRef.current = onDnsPending;
  useEffect(() => pendingRef.current?.(dnsPending), [dnsPending]);

  return (
    <div className="flex flex-col gap-control">
      <Field label={t('setup.token.label')}>
        <div className="flex gap-inline">
          <Input
            icon={KeyRound}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            placeholder={t('setup.token.placeholder')}
            className="flex-1 font-code"
            onChange={(e) => {
              setToken(e.target.value);
              setResult(null);
              setFailure(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void check();
              }
            }}
          />
          <Button size="lg" icon={RefreshCw} loading={busy} disabled={!token.trim()} onClick={() => void check()} className="w-[168px]">
            {t('setup.token.check')}
          </Button>
        </div>
      </Field>

      <div aria-live="polite" className="flex flex-col gap-inline">
        {result?.ok ? (
          <>
            <StatusLine tone={dnsPending ? 'warning' : 'success'}>
              {dnsPending && domain ? t('setup.token.dnsInactive', { domain }) : domain ? t('setup.token.connected', { domain }) : t('setup.token.connectedNoDomain')}
            </StatusLine>
            {/* At the registrar: DNSSEC off first (on, the domain stops resolving), then Cloudflare's name servers. */}
            {dnsPending && zone ? (
              <DomainMoveGuide nameServers={zone.nameServers} wait={t('setup.token.dnsWait')} recheck={recheck} />
            ) : null}
            {notice === 'other_mail' ? <StatusLine tone="warning">{t('setup.token.otherMail', { n: stepNumber('receiving') })}</StatusLine> : null}
            {/* Passed without a permission only one feature needs: named, so it is no surprise when that feature asks. */}
            {optional.length ? (
              <StatusLine tone="muted" action={editToken}>
                {t('setup.token.optionalMissing', { list: optionalList(optional, t) })}
              </StatusLine>
            ) : null}
          </>
        ) : connectedNote && !result && !failure ? (
          <StatusLine tone="success">{connectedNote}</StatusLine>
        ) : null}

        {problem ? (
          <StatusLine
            tone="error"
            action={
              <>
                {problem.fix === 'newToken' ? newToken : null}
                {problem.fix === 'retry' ? retry : null}
                {result?.problem === 'network' ? (
                  <CopyButton
                    label={t('setup.diagnostics.copy')}
                    text={[`problem: network`, `app: ${config.version} (${config.platform})`, `at: ${new Date().toISOString()}`].join('\n')}
                  />
                ) : null}
              </>
            }
          >
            {t(problem.key, { domain: domain ?? '', missing, n: result?.missing.length ?? 0, apex: result?.zones[0]?.name ?? '' })}
          </StatusLine>
        ) : null}

        {/* R2 is a separate fix: shown with a passing check and next to a permission problem alike. */}
        {r2Missing ? <StatusLine tone="warning">{t('setup.r2.notice')}</StatusLine> : null}

        {/* Missing permissions: the same token, edited in Cloudflare, then checked again (R2 joins in when it is off too: one check for both). */}
        {problem?.fix === 'editToken' ? (
          <StepGuide
            label={t('setup.token.editSteps')}
            steps={[
              { text: t(result?.tokenKind === 'account' ? 'setup.token.editStep.openAccount' : 'setup.token.editStep.open'), link: { label: t('setup.run.editToken'), url: tokenListUrl(result?.tokenKind ?? null) } },
              // Where each policy's pencil is: the guide above, on the same screen, with its pictures.
              { text: t('setup.token.editStep.add') },
              { text: t('setup.token.editStep.save') },
              ...(r2Step ? [r2Step] : []),
              { text: t('setup.token.editStep.recheck'), more: recheck },
            ]}
          />
        ) : r2Step ? (
          <StepGuide label={t('setup.r2.steps')} steps={[r2Step, { text: t('setup.token.editStep.recheck'), more: recheck }]} />
        ) : null}

        {/* The domain is not in the token's account: another account, or not on Cloudflare at all. */}
        {problem?.fix === 'zoneBranches' ? (
          <StepGuide
            choices
            label={t('setup.token.zoneMissing.label')}
            steps={[
              { text: t('setup.token.zoneMissing.otherAccount'), link: { label: t('setup.token.newToken'), url: tokenTemplateUrl() } },
              {
                text: t('setup.token.zoneMissing.notAdded', { domain: domain ?? '' }),
                fact: t('setup.token.zoneMissing.notAddedFact'),
                link: { label: t('setup.token.zoneMissing.howTo'), url: ADD_DOMAIN_URL },
                more: recheck,
              },
            ]}
          />
        ) : null}

        {result?.problem === 'account_choice' ? (
          <Field label={t('setup.token.account')}>
            <div className="flex gap-inline">
              <Select value={accountId} onChange={(e) => setAccountId(e.target.value)} className="flex-1">
                <option value="" disabled>
                  {t('setup.token.accountPlaceholder')}
                </option>
                {result.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
              <Button size="lg" disabled={!accountId} loading={busy} onClick={() => void check(accountId)}>
                {t('setup.token.useAccount')}
              </Button>
            </div>
          </Field>
        ) : null}

        {failure ? (
          <StatusLine tone="error" action={retry}>
            {t('setup.token.checkFailed')} · {t(errorKey(failure))}
          </StatusLine>
        ) : null}
      </div>
    </div>
  );
}
