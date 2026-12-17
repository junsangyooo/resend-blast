import { useState, type ReactNode } from 'react';
import { Bot, KeyRound, Plus, Trash2 } from 'lucide-react';
import { AGENT_CLIENT_NAME, AGENT_CLIENTS, SCOPES, type AccessToken, type AgentClient, type AgentInstallResult, type AuditEntry, type CreatedToken, type InstalledAgent, type Scope } from '@email-blast/api';
import { Badge, Button, Checkbox, ConfirmDialog, Dialog, EmptyState, Field, IconButton, Input, Switch, Table, type Column } from '../../../components/ui';
import { api, host } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT, type Key } from '../../../lib/i18n';
import { usePaged } from '../../../lib/paged';
import { useQuery } from '../../../lib/query';
import { dateTime } from '../../../lib/format';
import { useSession } from '../../../app/session';
import { Card, CodeValue, CopyButton, Facts, SectionFrame, StatusLine } from '../parts';
import { SectionPending } from './Loading';

export const SCOPE_NAME: Record<Scope, Key> = {
  read: 'settings.scope.read',
  draft: 'settings.scope.draft',
  send: 'settings.scope.send',
  lists: 'settings.scope.lists',
  admin: 'settings.scope.admin',
};
const SCOPE_FACT: Record<Scope, Key> = {
  read: 'settings.scope.readFact',
  draft: 'settings.scope.draftFact',
  send: 'settings.scope.sendFact',
  lists: 'settings.scope.listsFact',
  admin: 'settings.scope.adminFact',
};
/** What an agent token may get: the Worker refuses admin (settings, tokens, deletions stay with the apps). */
export const AGENT_SCOPES: readonly Scope[] = SCOPES.filter((s) => s !== 'admin');
const DEFAULT_SCOPES: Scope[] = ['read', 'draft'];

export const CLIENT_NAME: Record<AgentClient, string> = AGENT_CLIENT_NAME;

/** Token name: 1–64 characters, no control characters (it is the audit actor 'agent:<name>'). */
export function tokenNameError(name: string): Key | null {
  const n = name.trim();
  if (!n) return 'settings.error.required';
  if ([...n].length > 64) return 'settings.error.tooLong';
  if (/[\u0000-\u001f\u007f]/.test(n)) return 'settings.agents.nameInvalid';
  return null;
}

function Scopes({ scopes }: { scopes: Scope[] }) {
  const { t } = useT();
  return (
    <span className="flex flex-wrap gap-tight">
      {scopes.map((s) => (
        <Badge key={s} tone={s === 'admin' ? 'warning' : 'neutral'}>
          {t(SCOPE_NAME[s])}
        </Badge>
      ))}
    </span>
  );
}

function ScopePicker({ value, onChange, options }: { value: Scope[]; onChange: (v: Scope[]) => void; options: readonly Scope[] }) {
  const { t } = useT();
  return (
    <div className="grid grid-cols-2 gap-inline">
      {options.map((s) => (
        <Checkbox
          key={s}
          checked={value.includes(s)}
          label={t(SCOPE_NAME[s])}
          description={t(SCOPE_FACT[s])}
          onChange={(on) => onChange(on ? [...value, s] : value.filter((x) => x !== s))}
        />
      ))}
    </div>
  );
}

/** 에이전트: access tokens (shown once), installing the MCP entry into an AI client, and the audit log. */
export function AgentsSection() {
  const { t } = useT();
  return (
    <SectionFrame title={t('settings.section.agents')} description={t('settings.agents.description')}>
      <Install />
      <Tokens />
      <Audit />
    </SectionFrame>
  );
}

function Tokens() {
  const { t, lang } = useT();
  const tokens = useQuery(() => api.tokens(), []);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Scope[]>(DEFAULT_SCOPES);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [revoking, setRevoking] = useState<AccessToken | null>(null);
  const nameErr = tokenNameError(name);

  const create = async () => {
    setTried(true);
    if (nameErr || !scopes.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api.createToken(name.trim(), scopes);
      setCreated(made);
      setName('');
      setScopes(DEFAULT_SCOPES);
      setTried(false);
      tokens.retry();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const active = tokens.data?.filter((x) => !x.revokedAt);
  const columns: Column<AccessToken>[] = [
    { key: 'name', header: t('settings.agents.col.name'), cell: (r) => <span className="font-medium break-all">{r.name}</span> },
    { key: 'scopes', header: t('settings.agents.col.scopes'), cell: (r) => <Scopes scopes={r.scopes} /> },
    { key: 'created', header: t('settings.agents.col.created'), cell: (r) => dateTime(r.createdAt, lang), width: '130px' },
    { key: 'used', header: t('settings.agents.col.used'), cell: (r) => (r.lastUsedAt ? dateTime(r.lastUsedAt, lang) : t('settings.agents.neverUsed')), width: '130px' },
    { key: 'revoke', header: <span className="sr-only">{t('settings.agents.revoke')}</span>, cell: (r) => <IconButton icon={Trash2} size="sm" label={t('settings.agents.revokeName', { name: r.name })} onClick={() => setRevoking(r)} />, width: '48px', align: 'end' },
  ];

  return (
    <Card title={t('settings.agents.tokens')} description={t('settings.agents.tokensFact')}>
      <div className="flex flex-col gap-block rounded-card bg-bg-subtle p-block">
        <Field label={t('settings.agents.tokenName')} error={tried && nameErr ? t(nameErr, { n: 64 }) : undefined}>
          <Input value={name} placeholder={t('settings.agents.tokenNamePlaceholder')} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void create()} />
        </Field>
        <Field label={t('settings.agents.scopes')} error={tried && !scopes.length ? t('settings.agents.scopeRequired') : undefined}>
          <ScopePicker value={scopes} onChange={setScopes} options={AGENT_SCOPES} />
        </Field>
        {/* The Worker gives admin to the installed apps only (device tokens). */}
        <StatusLine tone="muted">
          {t('settings.scope.admin')} · {t('settings.scope.adminFact')}
        </StatusLine>
        {error ? (
          <StatusLine tone="error">
            {t('settings.agents.createFailed')} · {t(errorKey(error))}
          </StatusLine>
        ) : null}
        <div>
          <Button variant="primary" icon={Plus} onClick={() => void create()} loading={busy}>
            {t('settings.agents.create')}
          </Button>
        </div>
      </div>
      {!active ? (
        <SectionPending query={tokens} rows={2} />
      ) : active.length === 0 ? (
        <EmptyState icon={KeyRound} title={t('settings.agents.noTokens')} description={t('settings.agents.noTokensHint')} />
      ) : (
        <Table label={t('settings.agents.tokens')} columns={columns} rows={active} rowKey={(r) => r.id} />
      )}
      <Dialog
        open={created !== null}
        onClose={() => setCreated(null)}
        title={t('settings.agents.createdTitle', { name: created?.name ?? '' })}
        size="md"
        footer={
          <Button variant="primary" onClick={() => setCreated(null)}>
            {t('settings.agents.copiedClose')}
          </Button>
        }
      >
        {created ? (
          <div className="flex flex-col gap-control">
            <StatusLine tone="warning">{t('settings.agents.shownOnce')}</StatusLine>
            <div className="flex items-center gap-inline">
              <CodeValue className="flex-1">{created.token}</CodeValue>
              <CopyButton text={created.token} size="md" />
            </div>
            <Scopes scopes={created.scopes} />
          </div>
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title={t('settings.agents.revokeTitle', { name: revoking?.name ?? '' })}
        description={t('settings.agents.revokeText')}
        confirmLabel={t('settings.agents.revoke')}
        onConfirm={async () => {
          if (!revoking) return;
          await api.revokeToken(revoking.id);
          tokens.retry();
        }}
      />
    </Card>
  );
}

const TOKEN_STATE: Record<InstalledAgent['token'], { key: Key; tone: 'success' | 'warning' | 'error' | 'neutral' }> = {
  active: { key: 'settings.agents.state.active', tone: 'success' },
  revoked: { key: 'settings.agents.state.revoked', tone: 'error' },
  missing: { key: 'settings.agents.state.missing', tone: 'warning' },
  unknown: { key: 'settings.agents.state.unknown', tone: 'neutral' },
};

function Install() {
  const { t } = useT();
  const { config } = useSession();
  const desktop = config.mode === 'desktop';
  const agents = useQuery(desktop ? () => host.agents() : null, [desktop]);
  const [installing, setInstalling] = useState<AgentClient | null>(null);

  return (
    <Card title={t('settings.agents.install')} description={t('settings.agents.installFact')}>
      {!desktop ? (
        <StatusLine tone="muted">{t('settings.agents.desktopOnly')}</StatusLine>
      ) : agents.data === undefined ? (
        <SectionPending query={agents} rows={2} />
      ) : (
        <ul className="flex flex-col rounded-card border border-border-default">
          {AGENT_CLIENTS.map((c) => {
            const a = agents.data?.find((x) => x.client === c);
            const st = a ? TOKEN_STATE[a.token] : null;
            return (
              <li key={c} className="flex items-center gap-control border-b border-border-default px-block py-control last:border-b-0">
                <Bot size={18} className="shrink-0 text-icon-default" aria-hidden />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex flex-wrap items-center gap-inline text-body-strong font-semibold">
                    {CLIENT_NAME[c]}
                    {a && st ? <Badge tone={a.configured ? st.tone : 'warning'}>{a.configured ? t(st.key) : t('settings.agents.state.notConfigured')}</Badge> : null}
                  </span>
                  {a ? <span className="truncate font-code text-caption text-text-muted">{a.configPath}</span> : null}
                  {a?.configError ? <span className="text-caption text-status-error">{t('settings.agents.configError')}</span> : null}
                </div>
                <Button size="sm" onClick={() => setInstalling(c)}>
                  {a ? t('settings.agents.reinstall') : t('settings.agents.installButton')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {installing ? (
        <InstallDialog client={installing} onClose={() => setInstalling(null)} onDone={() => agents.retry()} />
      ) : null}
    </Card>
  );
}

function InstallDialog({ client, onClose, onDone }: { client: AgentClient; onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const [scopes, setScopes] = useState<Scope[]>(DEFAULT_SCOPES);
  const [write, setWrite] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<AgentInstallResult | null>(null);

  const install = async () => {
    if (!scopes.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await host.installAgent({ client, scopes, write }));
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!busy}
      size="lg"
      title={t('settings.agents.installTitle', { client: CLIENT_NAME[client] })}
      footer={
        result ? (
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" onClick={() => void install()} loading={busy} disabled={!scopes.length}>
              {t('settings.agents.installButton')}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="flex flex-col gap-block">
          <StatusLine tone="success">{result.written ? t('settings.agents.written', { client: CLIENT_NAME[client] }) : t('settings.agents.notWritten')}</StatusLine>
          <Facts
            rows={[
              [t('settings.agents.configPath'), <span className="font-code text-caption break-all">{result.configPath}</span>],
              [t('settings.agents.credentialsPath'), <span className="font-code text-caption break-all">{result.credentialsPath}</span>],
              ...(result.backupPath ? ([[t('settings.agents.backupPath'), <span className="font-code text-caption break-all">{result.backupPath}</span>]] as [string, ReactNode][]) : []),
            ]}
          />
          {result.replacedTokenId ? <span className="text-caption text-text-muted">{t('settings.agents.replaced')}</span> : null}
          {!result.written ? (
            <>
              {result.command ? (
                <div className="flex flex-col gap-tight">
                  <span className="text-label font-medium">{t('settings.agents.command')}</span>
                  <div className="flex items-start gap-inline">
                    <CodeValue className="flex-1">{result.command}</CodeValue>
                    <CopyButton text={result.command} />
                  </div>
                </div>
              ) : null}
              <div className="flex flex-col gap-tight">
                <span className="text-label font-medium">{t('settings.agents.snippet')}</span>
                <div className="flex items-start gap-inline">
                  <CodeValue className="max-h-48 flex-1 overflow-auto whitespace-pre">{result.snippet}</CodeValue>
                  <CopyButton text={result.snippet} />
                </div>
              </div>
            </>
          ) : null}
          <span className="text-caption text-text-muted">{t('settings.agents.restart', { client: CLIENT_NAME[client] })}</span>
        </div>
      ) : (
        <div className="flex flex-col gap-block">
          <Field label={t('settings.agents.scopes')} error={!scopes.length ? t('settings.agents.scopeRequired') : undefined}>
            <ScopePicker value={scopes} onChange={setScopes} options={AGENT_SCOPES} />
          </Field>
          <Switch checked={write} onChange={setWrite} label={t('settings.agents.write')} description={write ? t('settings.agents.writeFact') : t('settings.agents.pasteFact')} />
          {scopes.includes('send') ? (
            <StatusLine tone="warning">{t('settings.agents.sendFact')}</StatusLine>
          ) : null}
          {error ? (
            <StatusLine tone="error">
              {t('settings.agents.installFailed')} · {t(errorKey(error))}
            </StatusLine>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function Audit() {
  const { t, lang } = useT();
  const log = usePaged((cursor) => api.audit({ cursor, limit: 50 }), []);
  // Agent actors are 'agent:<token id>': the names come from the token list (revoked tokens included).
  const tokens = useQuery(() => api.tokens(), []);
  const names = new Map((tokens.data ?? []).map((tk) => [tk.id, tk.name]));
  const columns: Column<AuditEntry>[] = [
    { key: 'at', header: t('settings.audit.at'), cell: (r) => <span className="whitespace-nowrap">{dateTime(r.at, lang)}</span>, width: '130px' },
    { key: 'actor', header: t('settings.audit.actor'), cell: (r) => <span className="break-all">{actorName(r.actor, t, names)}</span>, width: '180px' },
    { key: 'action', header: t('settings.audit.action'), cell: (r) => <span className="font-code text-caption">{r.action}</span> },
    { key: 'target', header: t('settings.audit.target'), cell: (r) => <span className="break-all">{r.target ?? '—'}</span> },
  ];
  return (
    <Card title={t('settings.audit.title')} description={t('settings.audit.fact')}>
      {log.items === undefined ? (
        <SectionPending query={log} rows={3} />
      ) : log.items.length === 0 ? (
        <EmptyState title={t('settings.audit.empty')} />
      ) : (
        <>
          <Table label={t('settings.audit.title')} columns={columns} rows={log.items} rowKey={(r) => r.id} />
          {log.moreError ? (
            <StatusLine tone="error">
              {t('settings.audit.moreFailed')} · {t(errorKey(log.moreError))}
            </StatusLine>
          ) : null}
          {log.hasMore ? (
            <div>
              <Button size="sm" onClick={log.loadMore} loading={log.loadingMore}>
                {t('settings.audit.more')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}

/** 'app' · 'agent:<token id>' (shown with the token's name from `names`, else the id) · 'ai' · 'telegram' · 'discord' · 'cron' in the person's words. */
export function actorName(actor: string, t: (k: Key, v?: Record<string, string | number>) => string, names: ReadonlyMap<string, string> = new Map()): string {
  if (actor.startsWith('agent:')) return t('settings.audit.actorAgent', { name: names.get(actor.slice(6)) ?? actor.slice(6) });
  const known: Record<string, Key> = { app: 'settings.audit.actorApp', ai: 'settings.audit.actorAi', cron: 'settings.audit.actorCron' };
  if (known[actor]) return t(known[actor]);
  if (actor === 'telegram') return 'Telegram';
  if (actor === 'discord') return 'Discord';
  return actor;
}
