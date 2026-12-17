import { useState } from 'react';
import { KeyRound, RefreshCw, Terminal } from 'lucide-react';
import { AGENT_CLIENT_NAME, CLI_PROVIDER, isAiKey, isModelId, type AiModelOption, type AiProvider, type CliId, type CliProblem, type CliStatusView } from '@email-blast/api';
import { useSession } from '../../../app/session';
import { StepGuide, type GuideStep } from '../../../components/StepGuide';
import { Badge, Button, ConfirmDialog, cx, Field, Input, Select, Spinner } from '../../../components/ui';
import { host } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT, type Key } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { useReloadAfterConnect, useSettingsData } from '../data';
import { Card, ConnectionAlert, StatusLine } from '../parts';
import { AI_KEYS_URL, CLI_LOGIN, cliInstall } from './guides';

export const PROVIDER_NAME: Record<AiProvider, string> = { anthropic: 'Anthropic', openai: 'OpenAI' };
export const CLI_NAME: Record<CliId, string> = AGENT_CLIENT_NAME;

export { isAiKey, isModelId };

/** Where the commands are typed, on the computer the app runs on. */
const TERMINAL_WHERE: Record<'darwin' | 'win32' | 'linux', Key> = {
  darwin: 'settings.ai.guide.where.mac',
  win32: 'settings.ai.guide.where.win',
  linux: 'settings.ai.guide.where.linux',
};

/**
 * Getting CLIs ready (the one picked, or every one when none is usable yet): install (those not installed, or
 * installed through npm on Windows, which the app does not run), sign in, then check again. The commands are for
 * this computer; the first step says where to type them.
 */
export function cliGuideSteps(clis: CliStatusView[], platform: 'darwin' | 'win32' | 'linux', t: (k: Key) => string, recheck: GuideStep['more']): GuideStep[] {
  const missing = clis.filter((c) => !c.installed || c.problem === 'cli_npm_shim');
  const where = t(TERMINAL_WHERE[platform]);
  const install: GuideStep = {
    text: t(missing.length > 1 ? 'settings.ai.guide.install' : 'settings.ai.guide.installOne'),
    fact: where,
    copy: missing.map((c) => ({ label: CLI_NAME[c.id], value: cliInstall(c.id, platform) })),
  };
  const login: GuideStep = {
    text: t('settings.ai.guide.login'),
    ...(missing.length ? {} : { fact: where }),
    copy: clis.map((c) => ({ label: CLI_NAME[c.id], value: CLI_LOGIN[c.id] })),
  };
  return [...(missing.length ? [install] : []), login, { text: t('settings.ai.guide.recheck'), more: recheck }];
}

/** Which CLIs the guide is for: the one picked when it is not ready, or all of them while none is usable. */
export function cliGuideTargets(clis: CliStatusView[], picked: CliId | null): CliStatusView[] {
  const chosen = clis.find((c) => c.id === picked);
  if (chosen) return cliState(chosen).ready ? [] : [chosen];
  return clis.some((c) => cliState(c).ready) ? [] : clis;
}

/** The copy for each CLI status code; a code this screen does not know yet reads as a failed check, never raw. */
export const CLI_PROBLEM_KEY: Record<CliProblem, Key> = {
  cli_missing: 'settings.ai.cli.missing',
  cli_login_required: 'settings.ai.cli.signedOut',
  cli_npm_shim: 'settings.ai.cli.npmShim',
  cli_check_failed: 'settings.ai.cli.problem',
};

/** What a detected CLI can do: ready, or the reason it cannot be picked. */
export function cliState(c: CliStatusView): { ready: boolean; key: Key } {
  if (!c.installed) return { ready: false, key: 'settings.ai.cli.missing' };
  if (c.signedIn === false) return { ready: false, key: 'settings.ai.cli.signedOut' };
  if (c.problem) return { ready: false, key: CLI_PROBLEM_KEY[c.problem] ?? 'settings.ai.cli.problem' };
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
  const keyOnly = useSession().config.mode === 'server';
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
  // A CLI may run its own default model: no model ID saved.
  const workspaceVia: 'api' | 'cli' | null = state?.connected ? 'api' : current?.provider ? 'cli' : null;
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
                <Button size="sm" onClick={() => setEditing(keyOnly ? 'api' : missingHere)}>
                  {missingHere === 'api' || keyOnly ? t('alert.ai_key_not_on_device.action') : t('settings.ai.pickCli')}
                </Button>
              }
            >
              {missingHere === 'api' ? t('alert.ai_key_not_on_device.title') : keyOnly ? t('settings.ai.serverKeyOnly') : t('settings.ai.cliNotOnDevice')}
            </StatusLine>
          ) : null}
          <span>
            {PROVIDER_NAME[current.provider]} · {current.model ? <span className="font-code">{current.model}</span> : t('settings.ai.cliDefaultModel')}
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
  const { config } = useSession();
  // The host says what it is: the Linux server's container has no AI CLI (and no browser to sign one in).
  const keyOnly = config.mode === 'server';
  const [via, setVia] = useState<'api' | 'cli'>(keyOnly ? 'api' : initialVia);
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
  const picked = clis.data?.find((c) => c.id === cli) ?? null;
  const cliReady = !!picked && cliState(picked).ready;
  const guideFor = clis.data ? cliGuideTargets(clis.data, cli) : [];
  const recheck = (
    <Button size="sm" icon={RefreshCw} onClick={clis.retry} loading={clis.loading}>
      {t('settings.ai.cliRecheck')}
    </Button>
  );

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
    if (via === 'cli' && (!cliReady || (model.trim() && !isModelId(model)))) return;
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
      {keyOnly ? (
        <StatusLine tone="muted">{t('settings.ai.serverKeyOnly')}</StatusLine>
      ) : (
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
      )}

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
          <StepGuide
            label={t('settings.ai.keyGuide')}
            steps={[
              { text: t('settings.ai.keyStep.open', { provider: PROVIDER_NAME[provider] }), link: { label: t('settings.ai.keyStep.openLink'), url: AI_KEYS_URL[provider] } },
              { text: t('settings.ai.keyStep.create'), fact: t('settings.ai.keyStep.createFact') },
              { text: t('settings.ai.keyStep.paste') },
            ]}
          />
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
          <Field label={t('settings.ai.cli')}>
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
                        'cursor-pointer',
                      )}
                    >
                      {/* A CLI not ready is still picked: its install and sign-in steps show below. */}
                      <input type="radio" name="cli" checked={cli === c.id} onChange={() => setCli(c.id)} className="accent-accent-default" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="text-body-strong font-semibold">
                          {CLI_NAME[c.id]} <span className="text-caption font-normal text-text-muted">{PROVIDER_NAME[CLI_PROVIDER[c.id]]}</span>
                        </span>
                        <span className="truncate text-caption text-text-muted">
                          {t(st.key)}
                          {c.version ? ` · ${c.version}` : ''}
                        </span>
                      </span>
                      <Badge tone={st.ready ? 'success' : 'warning'}>{st.ready ? t('settings.ai.cli.usable') : t('settings.ai.cli.unusable')}</Badge>
                    </label>
                  );
                })}
                {guideFor.length ? (
                  <StepGuide label={t('settings.ai.guide')} steps={cliGuideSteps(guideFor, config.platform, t, <div>{recheck}</div>)} />
                ) : (
                  <div>{recheck}</div>
                )}
              </div>
            )}
          </Field>
          <Field label={t('settings.ai.model')} hint={t('settings.ai.cliModelHint')} error={tried && model.trim() && !isModelId(model) ? t('settings.ai.modelIdInvalid') : undefined}>
            <Input value={model} spellCheck={false} className="font-code" placeholder={t('settings.ai.modelId')} onChange={(e) => setModel(e.target.value)} />
          </Field>
          {tried && !cli ? <StatusLine tone="error">{t('settings.ai.cliRequired')}</StatusLine> : null}
          {tried && picked && !cliReady ? <StatusLine tone="error">{t('settings.ai.cliNotReady')}</StatusLine> : null}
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
