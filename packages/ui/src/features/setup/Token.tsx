import { useEffect, useRef, useState } from 'react';
import { ExternalLink, KeyRound, RefreshCw } from 'lucide-react';
import type { TokenCheck } from '@email-blast/api';
import { Button, Field, Input, Select } from '../../components/ui';
import { host, openExternal } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';
import { CopyButton, StatusLine } from '../settings/parts';
import { useSession } from '../../app/session';
import { TOKEN_PROBLEM, levelKey, optionalList, optionalMissing, stepNumber, tokenListUrl, tokenTemplateUrl, zoneNotice } from './wizard';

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
  const { t, lang } = useT();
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

  const problem = result && !result.ok && result.problem ? TOKEN_PROBLEM[result.problem] : null;
  const missing = result?.missing.map((m) => `${m.group} ${t(levelKey(m.level))}`).join(', ') ?? '';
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
            {dnsPending && zone ? (
              <div className="flex flex-col gap-inline rounded-card bg-bg-warning p-control text-body-sm">
                <StatusLine
                  tone="warning"
                  action={
                    <Button size="sm" icon={RefreshCw} onClick={() => void check()} loading={busy}>
                      {t('setup.token.recheck')}
                    </Button>
                  }
                >
                  {t('setup.token.dnsOutside')}
                </StatusLine>
                {zone.nameServers.length ? (
                  <div className="flex flex-col gap-tight">
                    <span className="text-caption text-text-muted">{t('setup.token.nameServers')}</span>
                    <ul className="font-code text-caption">
                      {zone.nameServers.map((ns) => (
                        <li key={ns}>{ns}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <span className="text-caption text-text-muted">{t('setup.token.dnsWait')}</span>
              </div>
            ) : null}
            {notice === 'other_mail' ? <StatusLine tone="warning">{t('setup.token.otherMail', { n: stepNumber('receiving') })}</StatusLine> : null}
            {/* Passed without a permission only one feature needs: named, so it is no surprise when that feature asks. */}
            {optional.length ? (
              <StatusLine tone="muted" action={editToken}>
                {t('setup.token.optionalMissing', { list: optionalList(optional, t, lang) })}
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
                {problem.fix === 'editToken' ? (
                  <>
                    {editToken}
                    {newToken}
                  </>
                ) : null}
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
        {result?.r2Enabled === false && result.r2Url ? (
          <StatusLine
            tone="warning"
            action={
              <Button size="sm" icon={ExternalLink} onClick={() => openExternal(result.r2Url!)}>
                {t('setup.r2.open')}
              </Button>
            }
          >
            {t('setup.r2.notice')}
          </StatusLine>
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
