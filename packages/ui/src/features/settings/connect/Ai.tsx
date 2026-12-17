import { useState } from 'react';
import { KeyRound, RefreshCw, Terminal } from 'lucide-react';
import { AGENT_CLIENT_NAME, CLI_PROVIDER, isAiKey, isModelId, type AiModelOption, type AiProvider, type CliId, type CliStatusView } from '@email-blast/api';
import { Badge, Button, ConfirmDialog, cx, Field, Input, Select, Spinner } from '../../../components/ui';
import { host } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT, type Key } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { useReloadAfterConnect, useSettingsData } from '../data';
import { Card, ConnectionAlert, StatusLine } from '../parts';

export const PROVIDER_NAME: Record<AiProvider, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };
export const CLI_NAME: Record<CliId, string> = AGENT_CLIENT_NAME;

export { isAiKey, isModelId };

/** What a detected CLI can do: ready, or the reason it cannot be picked. */
export function cliState(c: CliStatusView): { ready: boolean; key: Key } {
  if (!c.installed) return { ready: false, key: 'settings.ai.cli.missing' };
  if (c.signedIn === false) return { ready: false, key: 'settings.ai.cli.signedOut' };
  if (c.problem) return { ready: false, key: 'settings.ai.cli.problem' };
  return { ready: true, key: c.signedIn === null ? 'settings.ai.cli.installed' : 'settings.ai.cli.ready' };
}

/**
 * AI connection: an API key (stored on this computer and as a Worker secret; automatic AI needs it) or the
 * person's own Claude Code / Codex login (work they start only). Models come from the provider with the key.
 * The mode is this device's choice (GET /host/connections/ai); a workspace connected on another device shows
 * what this one still needs (its own key copy, or its own CLI) for Studio and chat.
 */
export function AiConnect({ onConnected }: { onConnected?: () => void }) {
  const { t } = useT();
  const { connections, settings } = useSettingsData();
  const reloadWorker = useReloadAfterConnect();
  const local = useQuery(() => host.aiState(), []);
  const reload = () => {
    reloadWorker();
    local.retry();
  };
  const state = connections.data?.ai;
  const current = settings.data?.ai;
  // The Worker holds the key only for 'api'; a provider without a key means a local CLI was picked.
  const workspaceVia: 'api' | 'cli' | null = state?.connected ? 'api' : current?.provider && current.model ? 'cli' : null;
  const connectedVia = workspaceVia ? (local.data?.via ?? workspaceVia) : null;
  // Known only when the host answered: an error is not "missing here".
  const missingHere = !local.data || !connectedVia ? null : connectedVia === 'api' ? (local.data.keyOnDevice ? null : 'api') : local.data.via === 'cli' ? null : 'cli';
  const [editing, setEditing] = useState<false | 'api' | 'cli'>(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const showForm = connectedVia === null || editing !== false;

  return (
    <Card
      title={t('settings.ai.connection')}
      status={
        connectedVia ? (
          <Badge tone="success">{connectedVia === 'api' ? t('settings.ai.viaApi') : t('settings.ai.viaCli')}</Badge>
        ) : state ? (
          <Badge>{t('settings.conn.notConnected')}</Badge>
        ) : null
      }
      actions={
        connectedVia && !editing ? (
          <>
            <Button size="sm" onClick={() => setEditing(connectedVia)}>
              {t('settings.ai.change')}
            </Button>
            <Button size="sm" onClick={() => setDisconnecting(true)}>
              {t('settings.conn.disconnect')}
            </Button>
          </>
        ) : null
      }
    >
      {connectedVia && current?.provider ? (
        <div className="flex flex-col gap-tight text-body-sm">
          <ConnectionAlert alert={state?.alert ?? null} />
          {missingHere && !editing ? (
            <StatusLine
              tone="warning"
              action={
                <Button size="sm" onClick={() => setEditing(missingHere)}>
                  {missingHere === 'api' ? t('alert.ai_key_not_on_device.action') : t('settings.ai.pickCli')}
                </Button>
              }
            >
              {missingHere === 'api' ? t('alert.ai_key_not_on_device.title') : t('settings.ai.cliNotOnDevice')}
            </StatusLine>
          ) : null}
          <span>
            {PROVIDER_NAME[current.provider]} · <span className="font-code">{current.model}</span>
          </span>
          {connectedVia === 'cli' ? <span className="text-caption text-text-muted">{t('settings.ai.cliFact')}</span> : null}
        </div>
      ) : null}
      {showForm ? (
        <AiForm
          initialVia={editing || 'api'}
          initialProvider={current?.provider ?? 'anthropic'}
          onDone={() => {
            setEditing(false);
            reload();
            onConnected?.();
          }}
          onCancel={editing ? () => setEditing(false) : undefined}
        />
      ) : null}
      <ConfirmDialog
        open={disconnecting}
        onClose={() => setDisconnecting(false)}
        title={t('settings.ai.disconnectTitle')}
        description={t('settings.ai.disconnectText')}
        confirmLabel={t('settings.conn.disconnect')}
        onConfirm={async () => {
          await host.disconnectAi();
          reload();
        }}
      />
    </Card>
  );
}

function AiForm({ initialVia, initialProvider, onDone, onCancel }: { initialVia: 'api' | 'cli'; initialProvider: AiProvider; onDone: () => void; onCancel?: () => void }) {
  const { t } = useT();
  const [via, setVia] = useState<'api' | 'cli'>(initialVia);
  const [provider, setProvider] = useState<AiProvider>(initialProvider);
  const [key, setKey] = useState('');
  const [models, setModels] = useState<AiModelOption[] | null>(null);
  const [model, setModel] = useState('');
  const [cli, setCli] = useState<CliId | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [tried, setTried] = useState(false);
  const clis = useQuery(via === 'cli' ? () => host.cliStatus() : null, [via]);

  const loadModels = async () => {
    setTried(true);
    if (!isAiKey(key) || loadingModels) return;
    setLoadingModels(true);
    setError(null);
    setModels(null);
    try {
      const list = await host.aiModels(provider, key.trim());
      setModels(list);
      setModel(list.find((m) => m.known)?.id ?? list[0]?.id ?? '');
    } catch (e) {
      setError(e);
    } finally {
      setLoadingModels(false);
    }
  };

  const connect = async () => {
    setTried(true);
    if (busy) return;
    if (via === 'api' && (!isAiKey(key) || !model)) return;
    if (via === 'cli' && (!cli || !isModelId(model))) return;
    setBusy(true);
    setError(null);
    try {
      if (via === 'api') await host.connectAi({ via: 'api', provider, model, key: key.trim() });
      else await host.connectAi({ via: 'cli', provider: CLI_PROVIDER[cli!], model: model.trim(), cli: cli! });
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const switchVia = (next: 'api' | 'cli') => {
    setVia(next);
    setModel('');
    setModels(null);
    setError(null);
    setTried(false);
  };

  return (
    <div className="flex flex-col gap-block">
      <div role="radiogroup" aria-label={t('settings.ai.via')} className="grid grid-cols-2 gap-control">
        {(['api', 'cli'] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={via === v}
            onClick={() => switchVia(v)}
            className={cx(
              'flex flex-col items-start gap-hair rounded-card border p-control text-left',
              via === v ? 'border-accent-default bg-bg-selected' : 'border-border-default hover:bg-bg-subtle',
            )}
          >
            <span className="flex items-center gap-inline text-body-strong font-semibold">
              {v === 'api' ? <KeyRound size={16} aria-hidden /> : <Terminal size={16} aria-hidden />}
              {v === 'api' ? t('settings.ai.viaApi') : t('settings.ai.viaCli')}
            </span>
            <span className="text-caption text-text-muted">{v === 'api' ? t('settings.ai.viaApiFact') : t('settings.ai.viaCliFact')}</span>
          </button>
        ))}
      </div>

      {via === 'api' ? (
        <>
          <Field label={t('settings.ai.provider')}>
            <Select
              value={provider}
              onChange={(e) => {
                setProvider(e.target.value as AiProvider);
                setModels(null);
                setModel('');
              }}
            >
              <option value="anthropic">Anthropic</option>
              <option value="openai">OpenAI</option>
            </Select>
          </Field>
          <Field label={t('settings.ai.key')} hint={t('settings.ai.keyHint')} error={tried && !isAiKey(key) ? t('settings.ai.keyInvalid') : undefined}>
            <div className="flex gap-inline">
              <Input
                icon={KeyRound}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={key}
                className="flex-1 font-code"
                placeholder={provider === 'anthropic' ? 'sk-ant-…' : 'sk-…'}
                onChange={(e) => {
                  setKey(e.target.value);
                  setModels(null);
                  setModel('');
                }}
                onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void loadModels()}
              />
              <Button size="lg" icon={RefreshCw} onClick={() => void loadModels()} loading={loadingModels}>
                {t('settings.ai.loadModels')}
              </Button>
            </div>
          </Field>
          <Field label={t('settings.ai.model')} hint={models ? undefined : t('settings.ai.modelAfterKey')} error={tried && models && !model ? t('settings.ai.modelRequired') : undefined}>
            <Select value={model} onChange={(e) => setModel(e.target.value)} disabled={!models?.length}>
              {!models?.length ? <option value="">{models ? t('settings.ai.noModels') : t('settings.ai.modelPlaceholder')}</option> : null}
              {models?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name === m.id ? m.id : `${m.name} · ${m.id}`}
                </option>
              ))}
            </Select>
          </Field>
        </>
      ) : (
        <>
          <Field label={t('settings.ai.cli')} hint={t('settings.ai.cliHint')}>
            {clis.data === undefined ? (
              clis.error ? (
                <StatusLine
                  tone="error"
                  action={
                    <Button size="sm" onClick={clis.retry}>
                      {t('common.retry')}
                    </Button>
                  }
                >
                  {t('settings.ai.cliCheckFailed')} · {t(errorKey(clis.error))}
                </StatusLine>
              ) : (
                <span className="flex items-center gap-inline text-body-sm text-text-muted">
                  <Spinner />
                  {t('settings.ai.cliChecking')}
                </span>
              )
            ) : (
              <div role="radiogroup" aria-label={t('settings.ai.cli')} className="flex flex-col gap-inline">
                {clis.data.map((c) => {
                  const st = cliState(c);
                  return (
                    <label
                      key={c.id}
                      className={cx(
                        'flex items-center gap-control rounded-card border p-control',
                        cli === c.id ? 'border-accent-default bg-bg-selected' : 'border-border-default',
                        st.ready ? 'cursor-pointer' : 'opacity-70',
                      )}
                    >
                      <input type="radio" name="cli" checked={cli === c.id} disabled={!st.ready} onChange={() => setCli(c.id)} className="accent-accent-default" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="text-body-strong font-semibold">
                          {CLI_NAME[c.id]} <span className="text-caption font-normal text-text-muted">{PROVIDER_NAME[CLI_PROVIDER[c.id]]}</span>
                        </span>
                        <span className="truncate text-caption text-text-muted">
                          {t(st.key)}
                          {c.version ? ` · ${c.version}` : ''}
                          {c.problem ? ` · ${c.problem}` : ''}
                        </span>
                      </span>
                      <Badge tone={st.ready ? 'success' : 'warning'}>{st.ready ? t('settings.ai.cli.usable') : t('settings.ai.cli.unusable')}</Badge>
                    </label>
                  );
                })}
                <div>
                  <Button size="sm" icon={RefreshCw} onClick={clis.retry} loading={clis.loading}>
                    {t('settings.ai.cliRecheck')}
                  </Button>
                </div>
              </div>
            )}
          </Field>
          <Field label={t('settings.ai.model')} hint={t('settings.ai.cliModelHint')} error={tried && !isModelId(model) ? t('settings.ai.modelRequired') : undefined}>
            <Input value={model} spellCheck={false} className="font-code" placeholder={t('settings.ai.modelId')} onChange={(e) => setModel(e.target.value)} />
          </Field>
          {tried && !cli ? <StatusLine tone="error">{t('settings.ai.cliRequired')}</StatusLine> : null}
        </>
      )}

      {error ? (
        <StatusLine tone="error">
          {t('settings.conn.failed')} · {t(errorKey(error))}
        </StatusLine>
      ) : null}
      <div className="flex gap-inline">
        <Button onClick={() => void connect()} loading={busy} disabled={via === 'api' && !models?.length}>
          {t('settings.ai.connect')}
        </Button>
        {onCancel ? (
          <Button onClick={onCancel} disabled={busy}>
            {t('common.cancel')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
