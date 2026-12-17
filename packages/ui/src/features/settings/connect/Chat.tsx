import { useEffect, useState } from 'react';
import { ExternalLink, KeyRound } from 'lucide-react';
import { isDiscordKey, isDiscordToken, isSnowflake, isTelegramToken, type DiscordConnectResult, type TelegramConnectResult } from '@email-blast/api';
import { Badge, Button, ConfirmDialog, Field, Input } from '../../../components/ui';
import { host, openExternal } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT } from '../../../lib/i18n';
import { useReloadAfterConnect, useSettingsData } from '../data';
import { Card, CodeValue, ConnectionAlert, CopyButton, StatusLine } from '../parts';

/** Checks the host repeats (connections.ts): the screen only keeps the person on the field. */
export { isDiscordKey, isDiscordToken, isSnowflake, isTelegramToken };

const LINK_POLL_MS = 3000;
const DISCORD_PORTAL = 'https://discord.com/developers/applications';

function Disconnect({ open, onClose, name, run }: { open: boolean; onClose: () => void; name: string; run: () => Promise<unknown> }) {
  const { t } = useT();
  const reload = useReloadAfterConnect();
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title={t('settings.chat.disconnectTitle', { name })}
      description={t('settings.chat.disconnectText', { name })}
      confirmLabel={t('settings.conn.disconnect')}
      onConfirm={async () => {
        await run();
        reload();
      }}
    />
  );
}

/**
 * Telegram: bot token → the bot's name and a t.me start link; pressing Start in Telegram links the chat.
 * The screen polls the connection state until the chat is linked.
 */
export function TelegramConnect() {
  const { t } = useT();
  const { connections } = useSettingsData();
  const reload = useReloadAfterConnect();
  const state = connections.data?.telegram;
  const [token, setToken] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<TelegramConnectResult | null>(null);
  const [editing, setEditing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const waiting = state?.connected === true && !state.chatLinked;

  const { retry } = connections;
  useEffect(() => {
    if (!waiting) return;
    const h = setInterval(retry, LINK_POLL_MS);
    return () => clearInterval(h);
  }, [waiting, retry]);

  const connect = async () => {
    setTried(true);
    if (!isTelegramToken(token) || busy) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await host.connectTelegram({ botToken: token.trim() }));
      setToken('');
      setTried(false);
      setEditing(false);
      reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const connected = state?.connected === true;
  return (
    <Card
      title="Telegram"
      status={
        state ? (
          state.chatLinked ? (
            <Badge tone="success">{t('settings.conn.connected')}</Badge>
          ) : connected ? (
            <Badge tone="warning">{t('settings.chat.waitingLink')}</Badge>
          ) : (
            <Badge>{t('settings.conn.notConnected')}</Badge>
          )
        ) : null
      }
      description={t('settings.telegram.howTo')}
      actions={
        connected && !editing ? (
          <>
            <Button size="sm" onClick={() => setEditing(true)}>
              {t('settings.chat.changeBot')}
            </Button>
            <Button size="sm" onClick={() => setDisconnecting(true)}>
              {t('settings.conn.disconnect')}
            </Button>
          </>
        ) : null
      }
    >
      {connected ? (
        <div className="flex flex-col gap-inline text-body-sm">
          <ConnectionAlert alert={state?.alert ?? null} />
          {state?.botName ? <span>@{state.botName}</span> : null}
          {waiting ? (
            result ? (
              <StatusLine
                tone="warning"
                action={
                  <Button size="sm" icon={ExternalLink} onClick={() => openExternal(result.startLink)}>
                    {t('settings.telegram.openStart')}
                  </Button>
                }
              >
                {t('settings.telegram.pressStart', { bot: result.botName })}
              </StatusLine>
            ) : (
              <StatusLine tone="warning">{t('settings.telegram.relink')}</StatusLine>
            )
          ) : state?.chatLinked ? (
            <StatusLine tone="success">{t('settings.telegram.linked')}</StatusLine>
          ) : null}
        </div>
      ) : null}
      {!connected || editing ? (
        <div className="flex flex-col gap-block">
          <Field label={t('settings.telegram.token')} error={tried && !isTelegramToken(token) ? t('settings.telegram.tokenInvalid') : undefined}>
            <Input
              icon={KeyRound}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              className="font-code"
              placeholder="123456789:AA…"
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void connect()}
            />
          </Field>
          {error ? (
            <StatusLine tone="error">
              {t('settings.conn.failed')} · {t(errorKey(error))}
            </StatusLine>
          ) : null}
          <div className="flex gap-inline">
            <Button onClick={() => void connect()} loading={busy}>
              {t('settings.chat.connect')}
            </Button>
            {editing ? (
              <Button onClick={() => setEditing(false)} disabled={busy}>
                {t('common.cancel')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <Disconnect open={disconnecting} onClose={() => setDisconnecting(false)} name="Telegram" run={() => host.disconnectTelegram()} />
    </Card>
  );
}

interface DiscordInput {
  applicationId: string;
  botToken: string;
  channelId: string;
  publicKey: string;
  /** The person's own Discord user id: only their approval buttons count. Optional. */
  userId: string;
}

const EMPTY_DISCORD: DiscordInput = { applicationId: '', botToken: '', channelId: '', publicKey: '', userId: '' };

export function discordErrors(d: DiscordInput) {
  return {
    applicationId: !isSnowflake(d.applicationId),
    botToken: !isDiscordToken(d.botToken),
    channelId: !isSnowflake(d.channelId),
    publicKey: d.publicKey.trim() !== '' && !isDiscordKey(d.publicKey),
    userId: d.userId.trim() !== '' && !isSnowflake(d.userId.trim()),
  };
}

/**
 * Without the person's Discord user id the bot posts cards but no button decides anything (anyone else in the
 * server could press them): approvals stay in the app and Telegram. Set here without re-entering the bot.
 */
function DiscordApprover() {
  const { t } = useT();
  const { settings, patch } = useSettingsData();
  const [value, setValue] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const approverId = settings.data?.notify.discord.approverId;
  if (approverId === undefined) return null;
  if (approverId) return <StatusLine tone="muted">{t('settings.discord.approver', { id: approverId })}</StatusLine>;
  const invalid = !isSnowflake(value.trim());
  const save = async () => {
    setTried(true);
    if (invalid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await patch({ notify: { discord: { approverId: value.trim() } } });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-inline">
      <StatusLine tone="warning">{t('settings.discord.approverOff')}</StatusLine>
      <Field label={t('settings.discord.userId')} hint={t('settings.discord.userIdHint')} error={tried && invalid ? t('settings.discord.idInvalid') : undefined}>
        <div className="flex gap-inline">
          <Input
            value={value}
            inputMode="numeric"
            spellCheck={false}
            autoComplete="off"
            className="flex-1 font-code"
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void save()}
          />
          <Button size="lg" onClick={() => void save()} loading={busy}>
            {t('settings.discord.saveUserId')}
          </Button>
        </div>
      </Field>
      {error ? (
        <StatusLine tone="error">
          {t('settings.save.failed')} · {t(errorKey(error))}
        </StatusLine>
      ) : null}
    </div>
  );
}

/**
 * Discord: the bot posts to a channel in the person's own server. After connecting, the Interactions Endpoint
 * URL goes into the Developer Portal (approval buttons).
 */
export function DiscordConnect() {
  const { t } = useT();
  const { connections } = useSettingsData();
  const reload = useReloadAfterConnect();
  const state = connections.data?.discord;
  const [input, setInput] = useState<DiscordInput>(EMPTY_DISCORD);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<DiscordConnectResult | null>(null);
  const [editing, setEditing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const errs = discordErrors(input);

  const connect = async () => {
    setTried(true);
    if (Object.values(errs).some(Boolean) || busy) return;
    setBusy(true);
    setError(null);
    try {
      setResult(
        await host.connectDiscord({
          applicationId: input.applicationId.trim(),
          botToken: input.botToken.trim(),
          channelId: input.channelId.trim(),
          publicKey: input.publicKey.trim() || undefined,
          userId: input.userId.trim() || null,
        }),
      );
      setInput(EMPTY_DISCORD);
      setTried(false);
      setEditing(false);
      reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const connected = state?.connected === true;
  const field = (k: keyof DiscordInput) => ({
    value: input[k],
    onChange: (e: { target: { value: string } }) => setInput({ ...input, [k]: e.target.value }),
    onKeyDown: (e: { key: string; nativeEvent: { isComposing: boolean } }) => e.key === 'Enter' && !e.nativeEvent.isComposing && void connect(),
    spellCheck: false,
    autoComplete: 'off',
    className: 'font-code',
  });
  return (
    <Card
      title="Discord"
      status={state ? connected ? <Badge tone="success">{t('settings.conn.connected')}</Badge> : <Badge>{t('settings.conn.notConnected')}</Badge> : null}
      description={
        <span className="flex flex-wrap items-center gap-x-inline">
          {t('settings.discord.howTo')}
          <button type="button" className="inline-flex items-center gap-tight font-medium text-accent-hover hover:underline" onClick={() => openExternal(DISCORD_PORTAL)}>
            Developer Portal
            <ExternalLink size={12} aria-hidden />
          </button>
        </span>
      }
      actions={
        connected && !editing ? (
          <>
            <Button size="sm" onClick={() => setEditing(true)}>
              {t('settings.chat.changeBot')}
            </Button>
            <Button size="sm" onClick={() => setDisconnecting(true)}>
              {t('settings.conn.disconnect')}
            </Button>
          </>
        ) : null
      }
    >
      {connected ? <ConnectionAlert alert={state?.alert ?? null} /> : null}
      {connected && !editing ? <DiscordApprover /> : null}
      {result ? (
        <div className="flex flex-col gap-inline">
          <StatusLine tone="success">{t('settings.discord.connected', { bot: result.botName })}</StatusLine>
          <span className="text-caption text-text-muted">{t('settings.discord.interactions')}</span>
          <div className="flex items-center gap-inline">
            <CodeValue className="flex-1">{result.interactionsUrl}</CodeValue>
            <CopyButton text={result.interactionsUrl} />
          </div>
        </div>
      ) : null}
      {!connected || editing ? (
        <div className="flex flex-col gap-block">
          <div className="grid grid-cols-2 gap-control">
            <Field label={t('settings.discord.applicationId')} error={tried && errs.applicationId ? t('settings.discord.idInvalid') : undefined}>
              <Input {...field('applicationId')} inputMode="numeric" />
            </Field>
            <Field label={t('settings.discord.channelId')} hint={t('settings.discord.channelHint')} error={tried && errs.channelId ? t('settings.discord.idInvalid') : undefined}>
              <Input {...field('channelId')} inputMode="numeric" />
            </Field>
          </div>
          <Field label={t('settings.discord.botToken')} error={tried && errs.botToken ? t('settings.discord.tokenInvalid') : undefined}>
            <Input {...field('botToken')} type="password" icon={KeyRound} />
          </Field>
          <Field label={t('settings.discord.publicKey')} hint={t('settings.discord.publicKeyHint')} error={tried && errs.publicKey ? t('settings.discord.keyInvalid') : undefined}>
            <Input {...field('publicKey')} />
          </Field>
          <Field
            label={t('settings.discord.userId')}
            hint={`${t('settings.discord.userIdOptional')} · ${t('settings.discord.userIdHint')}`}
            error={tried && errs.userId ? t('settings.discord.idInvalid') : undefined}
          >
            <Input {...field('userId')} inputMode="numeric" />
          </Field>
          {error ? (
            <StatusLine tone="error">
              {t('settings.conn.failed')} · {t(errorKey(error))}
            </StatusLine>
          ) : null}
          <div className="flex gap-inline">
            <Button onClick={() => void connect()} loading={busy}>
              {t('settings.chat.connect')}
            </Button>
            {editing ? (
              <Button onClick={() => setEditing(false)} disabled={busy}>
                {t('common.cancel')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <Disconnect open={disconnecting} onClose={() => setDisconnecting(false)} name="Discord" run={() => host.disconnectDiscord()} />
    </Card>
  );
}
