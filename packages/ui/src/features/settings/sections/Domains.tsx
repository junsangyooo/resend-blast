import { useCallback, useState } from 'react';
import { ExternalLink, Globe, KeyRound, Plus, RefreshCw, Send, Trash2, Wand2 } from 'lucide-react';
import { ApiError, type DomainEntry, type DomainOption, type DomainOptionState, type ResendDomainState, type SendingDomainStatus } from '@email-blast/api';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, IconButton, Skeleton, Switch, type Tone } from '../../../components/ui';
import { api, host, openExternal } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT, type Key } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { dateOnly } from '../../../lib/format';
import { ProvisionRun } from '../../setup/ProvisionRun';
import { ReceiveTest } from '../../setup/ReceiveTest';
import { CatchAllChoice, RulesDecisions, type RulesApplyHandle } from '../../setup/Rules';
import { CloudflareTokenGuide, DomainMoveGuide } from '../../setup/guides';
import { TokenForm } from '../../setup/Token';
import { ADD_DOMAIN_URL, DOMAIN_PROVISION, dnsRecordsUrl } from '../../setup/wizard';
import { ResendDnsDialog } from '../connect/ResendDns';
import { useSettingsData } from '../data';
import { CopyButton, SectionFrame, StatusLine } from '../parts';
import { SectionPending } from './Loading';

export const OPTION_STATE: Record<DomainOptionState, { key: Key; tone: Tone; note: Key | null }> = {
  active: { key: 'settings.domains.state.active', tone: 'success', note: null },
  available: { key: 'settings.domains.state.available', tone: 'neutral', note: null },
  dns_outside: { key: 'settings.domains.state.dnsOutside', tone: 'warning', note: 'settings.domains.note.dnsOutside' },
  other_mail: { key: 'settings.domains.state.otherMail', tone: 'warning', note: 'settings.domains.note.otherMail' },
  out_of_scope: { key: 'settings.domains.state.outOfScope', tone: 'error', note: 'settings.domains.note.outOfScope' },
};

const SENDING_STATE: Record<SendingDomainStatus['status'], { key: Key; tone: Tone }> = {
  ready: { key: 'settings.domains.sending.ready', tone: 'success' },
  unconfigured: { key: 'settings.domains.sending.pending', tone: 'warning' },
  unlocked: { key: 'settings.domains.sending.pending', tone: 'warning' },
  misconfigured: { key: 'settings.domains.sending.misconfigured', tone: 'error' },
};

/** Connected domains first, then those that can be added, then the ones that need work outside the app. */
const ORDER: DomainOptionState[] = ['active', 'available', 'other_mail', 'dns_outside', 'out_of_scope'];
export const sortOptions = (list: DomainOption[]) => [...list].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.name.localeCompare(b.name));

/** Resend's domain list, where a domain is added and verified. */
export const RESEND_DOMAINS_URL = 'https://resend.com/domains';

/**
 * The domains to list: every zone the token reaches. When that list cannot be read, the connected domains the
 * Worker knows stay listed (with no add or remove) beside the error, instead of the whole section failing.
 */
export function listedOptions(options: DomainOption[] | undefined, entries: DomainEntry[] | undefined): DomainOption[] | undefined {
  if (options) return sortOptions(options);
  if (!entries) return undefined;
  return entries.map((e) => ({ zoneId: null, name: e.domain, state: 'active', cfSending: e.cfSending, resendStatus: e.resendStatus }));
}

/** 도메인: every zone the token reaches with its state; add (same steps as setup), remove, copies, sending. */
export function DomainsSection() {
  const { t, lang } = useT();
  const { connections } = useSettingsData();
  const options = useQuery(() => host.domainOptions(), []);
  const entries = useQuery(() => api.domains(), []);
  const [adding, setAdding] = useState<DomainOption | null>(null);
  const [removing, setRemoving] = useState<DomainOption | null>(null);
  const [unrestored, setUnrestored] = useState<string[]>([]);
  // The token dialog, with the domain the new token must reach when opened from that domain's row.
  const [tokenFor, setTokenFor] = useState<{ domain: string | null } | null>(null);
  const { retry: reloadOptions } = options;
  const { retry: reloadEntries } = entries;
  const reload = useCallback(() => {
    reloadOptions();
    reloadEntries();
  }, [reloadOptions, reloadEntries]);

  const list = options.error && !options.data ? listedOptions(undefined, entries.data) : listedOptions(options.data, undefined);
  // Each carrier's state on its own line: Resend's (from its domain list) while Resend is connected, and
  // Cloudflare's onboarding below it. One domain can be ready for both.
  const resendConnected = !!connections.data?.resend.connected;
  return (
    <SectionFrame
      title={t('settings.section.domains')}
      description={t('settings.domains.description')}
      actions={
        <Button size="sm" icon={KeyRound} onClick={() => setTokenFor({ domain: null })}>
          {t('settings.domains.changeToken')}
        </Button>
      }
    >
      {options.error && !options.data ? (
        <StatusLine
          tone="error"
          action={
            <Button size="sm" onClick={options.retry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('settings.domains.optionsFailed')} · {t(errorKey(options.error))}
        </StatusLine>
      ) : null}
      {!list ? (
        <SectionPending query={options.error ? entries : options} rows={3} />
      ) : list.length === 0 ? (
        <EmptyState
          icon={Globe}
          title={t('settings.domains.empty')}
          description={t('settings.domains.emptyHint')}
          action={
            <Button size="sm" icon={KeyRound} onClick={() => setTokenFor({ domain: null })}>
              {t('settings.domains.changeToken')}
            </Button>
          }
        />
      ) : (
        <ul className="flex flex-col rounded-card border border-border-default">
          {list.map((o) => {
            const st = OPTION_STATE[o.state];
            const entry = entries.data?.find((e) => e.domain === o.name);
            // DNS not active yet: the registrar steps with this zone's name servers (the same guide as setup).
            const moveGuide = o.state === 'dns_outside' && o.nameServers?.length ? o.nameServers : null;
            return (
              <li key={`${o.zoneId}:${o.name}`} className="flex flex-col gap-inline border-b border-border-default p-block last:border-b-0">
                <div className="flex items-center gap-control">
                  <div className="flex min-w-0 flex-1 flex-col gap-hair">
                    <span className="flex flex-wrap items-center gap-inline">
                      <span className="truncate text-body-strong font-semibold">{o.name}</span>
                      <Badge tone={st.tone}>{t(st.key)}</Badge>
                    </span>
                    {entry ? <span className="text-caption text-text-muted">{t('settings.domains.added', { date: dateOnly(entry.addedAt, lang) })}</span> : null}
                    {st.note && !moveGuide ? <span className="text-caption text-text-muted">{t(st.note)}</span> : null}
                  </div>
                  {o.state === 'available' || o.state === 'other_mail' ? (
                    <Button size="sm" icon={Plus} onClick={() => setAdding(o)} disabled={!o.zoneId}>
                      {t('settings.domains.add')}
                    </Button>
                  ) : null}
                  {o.state === 'out_of_scope' ? (
                    <Button size="sm" icon={KeyRound} onClick={() => setTokenFor({ domain: o.name })}>
                      {t('settings.domains.changeToken')}
                    </Button>
                  ) : null}
                  {o.state === 'active' && o.zoneId ? <IconButton icon={Trash2} label={t('settings.domains.remove', { domain: o.name })} onClick={() => setRemoving(o)} /> : null}
                </div>
                {moveGuide ? (
                  <DomainMoveGuide
                    nameServers={moveGuide}
                    wait={t('settings.domains.dnsWait')}
                    recheck={
                      <span>
                        <Button size="sm" icon={RefreshCw} onClick={reload} loading={options.loading}>
                          {t('setup.token.recheck')}
                        </Button>
                      </span>
                    }
                  />
                ) : null}
                {o.state === 'active' && resendConnected ? <ResendState zoneId={o.zoneId} domain={o.name} status={o.resendStatus ?? entry?.resendStatus ?? 'none'} onRecheck={reload} busy={options.loading} /> : null}
                {o.state === 'active' && o.zoneId ? <SendingStatus zoneId={o.zoneId} onboarded={(o.cfSending ?? entry?.cfSending ?? 'none') !== 'none'} /> : null}
                {o.state === 'active' && o.zoneId && o.copyFrom?.length ? <CopyToggle zoneId={o.zoneId} from={o.copyFrom} on={(o.copyTo ?? []).length > 0} onChanged={reloadOptions} /> : null}
              </li>
            );
          })}
        </ul>
      )}
      {entries.error ? (
        <StatusLine
          tone="error"
          action={
            <Button size="sm" onClick={entries.retry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('settings.domains.entriesFailed')} · {t(errorKey(entries.error))}
        </StatusLine>
      ) : null}
      <div className="flex flex-col gap-tight text-caption text-text-muted">
        <span>{t('settings.domains.unsupported')}</span>
        {/* A domain not on Cloudflare yet never shows in this list: where it is added. */}
        <span className="flex flex-wrap items-center gap-inline">
          {t('settings.domains.notListed')}
          <Button size="sm" icon={ExternalLink} onClick={() => openExternal(ADD_DOMAIN_URL)}>
            {t('setup.token.zoneMissing.howTo')}
          </Button>
        </span>
      </div>

      {adding?.zoneId ? (
        <AddDomainDialog
          option={adding as DomainOption & { zoneId: string }}
          onClose={() => {
            setAdding(null);
            reload();
          }}
        />
      ) : null}
      {unrestored.length ? (
        <StatusLine tone="warning">
          {t('settings.domains.unrestored', { list: unrestored.map((x) => (x === 'catch_all' ? t('settings.domains.catchAllName') : x)).join(', ') })}
        </StatusLine>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t('settings.domains.removeTitle', { domain: removing?.name ?? '' })}
        description={t('settings.domains.removeText')}
        confirmLabel={t('common.delete')}
        onConfirm={async () => {
          if (!removing?.zoneId) return;
          const r = await host.removeDomain(removing.zoneId);
          setUnrestored(r.unrestored);
          reload();
        }}
      >
        {removing?.moved?.length ? <p className="text-body-sm">{t('settings.domains.removeMoved', { list: removing.moved.join(', ') })}</p> : null}
      </ConfirmDialog>
      <Dialog
        open={tokenFor !== null}
        onClose={() => setTokenFor(null)}
        title={t('settings.domains.tokenTitle')}
        description={t('settings.domains.tokenText')}
        size="lg"
        footer={<Button onClick={() => setTokenFor(null)}>{t('common.close')}</Button>}
      >
        {/* The same steps as setup: the reasons that open this dialog (out of scope, no domain) need a new token. */}
        <div className="flex flex-col gap-section">
          <CloudflareTokenGuide domain={tokenFor?.domain ?? null} />
          <TokenForm domain={null} onPassed={() => reload()} />
        </div>
      </Dialog>
    </SectionFrame>
  );
}

/** Sending with Resend: whether this domain can send through it (Resend verified it) or what to do in Resend first. */
/** Not ready in Resend: set up from the app (records written into the zone, verification asked); Resend's page only without a zone. */
function ResendState({ zoneId, domain, status, onRecheck, busy }: { zoneId: string | null; domain: string; status: ResendDomainState; onRecheck: () => void; busy: boolean }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const label = <span className="text-caption text-text-muted">{t('settings.domains.resend.label')}</span>;
  if (status === 'verified') {
    return (
      <div className="flex flex-wrap items-center gap-inline">
        {label}
        <Badge tone="success">{t('settings.domains.resend.ready')}</Badge>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-inline">
      {label}
      <Badge tone="warning">{t(status === 'unverified' ? 'settings.domains.resend.unverified' : 'settings.domains.resend.missing')}</Badge>
      {zoneId ? (
        <Button size="sm" icon={Wand2} onClick={() => setOpen(true)}>
          {t('settings.resend.dns.auto')}
        </Button>
      ) : (
        <Button size="sm" icon={ExternalLink} onClick={() => openExternal(RESEND_DOMAINS_URL)}>
          {t('settings.domains.resend.open')}
        </Button>
      )}
      <Button size="sm" icon={RefreshCw} onClick={onRecheck} loading={busy}>
        {t('settings.domains.sending.recheck')}
      </Button>
      {open && zoneId ? (
        <ResendDnsDialog
          zoneId={zoneId}
          domain={domain}
          onClose={() => {
            setOpen(false);
            onRecheck();
          }}
        />
      ) : null}
    </div>
  );
}

/** The copy of this domain's mail to the addresses its replaced catch-all forwarded to, on or off. */
function CopyToggle({ zoneId, from, on, onChanged }: { zoneId: string; from: string[]; on: boolean; onChanged: () => void }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await host.setDomainCopy(zoneId, { on: next });
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-tight">
      <Switch checked={on} disabled={busy} onChange={(v) => void set(v)} label={t('settings.domains.copy.label', { to: from.join(', ') })} description={t('settings.domains.copy.fact')} />
      {error ? (
        <StatusLine tone="error">
          {t('settings.domains.copy.failed')} · {t(errorKey(error))}
        </StatusLine>
      ) : null}
    </div>
  );
}

/** Cloudflare Email Sending for one connected domain: onboarding state, or the button that starts it. */
function SendingStatus({ zoneId, onboarded }: { zoneId: string; onboarded: boolean }) {
  const { t } = useT();
  const { connections } = useSettingsData();
  const status = useQuery(onboarded ? () => host.cloudflareSendingStatus(zoneId) : null, [zoneId, onboarded]);
  const [enabling, setEnabling] = useState(false);
  const [enabled, setEnabled] = useState<SendingDomainStatus | null>(null);
  const [error, setError] = useState<unknown>(null);

  const enable = async () => {
    setEnabling(true);
    setError(null);
    try {
      setEnabled(await host.enableCloudflareSending(zoneId));
      connections.retry();
    } catch (e) {
      setError(e);
    } finally {
      setEnabling(false);
    }
  };

  const notOnboarded = status.error instanceof ApiError && status.error.code === 'not_found';
  const s = enabled ?? status.data;
  const label = <span className="text-caption text-text-muted">{t('settings.domains.sending.label')}</span>;

  if (s) {
    const st = SENDING_STATE[s.status];
    return (
      <div className="flex flex-wrap items-center gap-inline">
        {label}
        <Badge tone={st.tone}>{t(st.key)}</Badge>
        {s.status !== 'ready' ? (
          <Button size="sm" icon={RefreshCw} onClick={() => (enabled ? void enable() : status.retry())} loading={status.loading || enabling}>
            {t('settings.domains.sending.recheck')}
          </Button>
        ) : null}
        {s.errors.length ? <CopyButton label={t('settings.domains.sending.copyDiagnostics')} text={[`domain: ${s.domain}`, `status: ${s.status}`, ...s.errors.map((e) => `dns: ${e}`)].join('\n')} /> : null}
      </div>
    );
  }
  if (onboarded && !notOnboarded) {
    if (status.error) {
      return (
        <StatusLine
          tone="error"
          action={
            <Button size="sm" onClick={status.retry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('settings.domains.sending.failed')} · {t(errorKey(status.error))}
        </StatusLine>
      );
    }
    return <Skeleton className="h-6 w-48" />;
  }
  return (
    <div className="flex flex-wrap items-center gap-inline">
      {label}
      <Badge>{t('settings.domains.sending.off')}</Badge>
      <Button size="sm" icon={Send} onClick={() => void enable()} loading={enabling}>
        {t('settings.domains.sending.enable')}
      </Button>
      {error ? (
        <StatusLine tone="error">
          {t('settings.domains.sending.enableFailed')} · {t(errorKey(error))}
        </StatusLine>
      ) : null}
    </div>
  );
}

type Phase = 'run' | 'rules' | 'test';

/**
 * A zone whose mail goes to another service: adding it needs that service's MX records deleted first (that inbox
 * then stops getting mail). The start stays off until "재확인" finds them gone.
 */
function OtherMailCheck({ option, onClear }: { option: DomainOption & { zoneId: string }; onClear: (clear: boolean) => void }) {
  const { t } = useT();
  const [state, setState] = useState<DomainOptionState>(option.state);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (state !== 'other_mail') return null;
  const recheck = async () => {
    setChecking(true);
    setError(null);
    try {
      const next = (await host.domainOptions()).find((o) => o.zoneId === option.zoneId)?.state ?? state;
      setState(next);
      setChecked(true);
      onClear(next !== 'other_mail');
    } catch (e) {
      setError(e);
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="flex flex-col gap-inline rounded-card border border-status-warning/40 p-block">
      <StatusLine tone="warning">{t('settings.domains.note.otherMail')}</StatusLine>
      <div className="flex flex-wrap gap-inline">
        <Button size="sm" icon={ExternalLink} onClick={() => openExternal(dnsRecordsUrl(null, option.name))}>
          {t('setup.run.openDns')}
        </Button>
        <Button size="sm" icon={RefreshCw} onClick={() => void recheck()} loading={checking}>
          {t('settings.domains.sending.recheck')}
        </Button>
      </div>
      {error ? (
        <StatusLine tone="error">
          {t('settings.domains.recheckFailed')} · {t(errorKey(error))}
        </StatusLine>
      ) : checked && !checking ? (
        <StatusLine tone="muted">{t('settings.domains.mxRemains')}</StatusLine>
      ) : null}
    </div>
  );
}

/** Adding a domain: the setup steps for that zone (progress stream), its existing rules, then a receive test. */
function AddDomainDialog({ option, onClose }: { option: DomainOption & { zoneId: string }; onClose: () => void }) {
  const { t } = useT();
  const { settings } = useSettingsData();
  const [phase, setPhase] = useState<Phase>('run');
  const [ran, setRan] = useState<boolean | null>(null);
  const [rules, setRules] = useState<RulesApplyHandle | null>(null);
  const [arrived, setArrived] = useState(false);
  // Nothing starts on open: the current catch-all, the copy and sending choices come first, then "수신 설정 시작".
  const [copy, setCopy] = useState(true);
  const [started, setStarted] = useState(false);
  // Cloudflare sending mode: onboarding the domain for sending too is the person's choice (on by default).
  const cloudflare = settings.data?.sending.mode === 'cloudflare';
  const [sending, setSending] = useState(true);
  const withSending = cloudflare && sending;
  const start = useCallback(
    (signal: AbortSignal) => {
      setStarted(true);
      return host.addDomain(option.zoneId, signal, { catchAllCopy: copy, sending: withSending });
    },
    [option.zoneId, copy, withSending],
  );
  const onRules = useCallback((h: RulesApplyHandle | null) => setRules(h), []);
  // Another mail service's MX records: the start waits until they are gone (the host checks again too).
  const [mxClear, setMxClear] = useState(option.state !== 'other_mail');

  const footer =
    phase === 'run' ? (
      <>
        {/* Why "다음" is off, next to it (as in the setup wizard's footer). */}
        {!ran ? <span className="self-center text-caption text-text-muted">{t('setup.locked.receiving')}</span> : null}
        <Button onClick={onClose}>{ran ? t('common.close') : t('common.cancel')}</Button>
        <Button variant="primary" disabled={!ran} onClick={() => setPhase('rules')}>
          {t('settings.domains.next', { step: t('setup.step.rules') })}
        </Button>
      </>
    ) : phase === 'rules' ? (
      <>
        {!rules ? <span className="self-center text-caption text-text-muted">{t('setup.locked.rules')}</span> : null}
        <Button onClick={onClose}>{t('common.close')}</Button>
        <Button
          variant="primary"
          disabled={!rules}
          loading={rules?.busy}
          onClick={async () => {
            if (rules && (await rules.apply())) setPhase('test');
          }}
        >
          {t('settings.domains.next', { step: t('setup.step.receiveTest') })}
        </Button>
      </>
    ) : (
      <>
        {!arrived ? (
          <>
            <span className="self-center text-caption text-text-muted">{t('setup.locked.receiveTest')}</span>
            <Button onClick={onClose}>{t('setup.skip')}</Button>
          </>
        ) : null}
        <Button variant="primary" onClick={onClose} disabled={!arrived}>
          {t('settings.domains.done')}
        </Button>
      </>
    );

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={phase !== 'run' || ran !== null}
      size="lg"
      title={t('settings.domains.addTitle', { domain: option.name })}
      description={phase === 'run' ? t('settings.domains.addText') : phase === 'rules' ? t('setup.rules.lead') : t('setup.test.lead')}
      footer={footer}
    >
      {phase === 'run' ? (
        <div className="flex flex-col gap-block">
          {!started ? <OtherMailCheck option={option} onClear={setMxClear} /> : null}
          {!started ? <CatchAllChoice zoneId={option.zoneId} copy={copy} onCopy={setCopy} /> : null}
          {!started && cloudflare ? <Switch checked={sending} onChange={setSending} label={t('settings.domains.add.sending')} description={t('settings.domains.add.sendingFact')} /> : null}
          <ProvisionRun
            key={withSending ? 'sending' : 'receiving'}
            steps={withSending ? DOMAIN_PROVISION : DOMAIN_PROVISION.filter((s) => s !== 'sending')}
            optional={['sending']}
            optionalMayFail
            start={start}
            startLabel={t('setup.run.start')}
            startDisabled={!mxClear}
            domain={option.name}
            accountId={null}
            onFinished={setRan}
          />
        </div>
      ) : phase === 'rules' ? (
        <RulesDecisions zoneId={option.zoneId} domain={option.name} onReady={onRules} />
      ) : (
        <ReceiveTest zoneId={option.zoneId} domain={option.name} fresh onArrived={() => setArrived(true)} />
      )}
    </Dialog>
  );
}

