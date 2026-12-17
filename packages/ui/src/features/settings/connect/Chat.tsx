import { useEffect, useState } from 'react';
import { ExternalLink, KeyRound } from 'lucide-react';
import { ApiError, isDiscordKey, isDiscordToken, isSnowflake, isTelegramToken, type ChatConnectProblem, type DiscordConnectResult, type TelegramConnectResult } from '@email-blast/api';
import { CopyValue, StepGuide } from '../../../components/StepGuide';
import { Badge, Button, ConfirmDialog, Field, Input } from '../../../components/ui';
import { host, openExternal } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT, type Key } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { useReloadAfterConnect, useSettingsData } from '../data';
import { Card, ConnectionAlert, StatusLine } from '../parts';
import { BOTFATHER_URL, DISCORD_NEW_APP_URL, TELEGRAM_NEW_BOT, discordInviteUrl } from './guides';

/** Checks the host repeats (connections.ts): the screen only keeps the person on the field. */
export { isDiscordKey, isDiscordToken, isSnowflake, isTelegramToken };

const LINK_POLL_MS = 3000;

type ChatProvider = 'telegram' | 'discord';

/** One line and next step per check the host names (it never says "disconnected" on a connect: nothing was connected). */
const CHAT_PROBLEM: Record<ChatProvider, Record<ChatConnectProblem, Key>> = {
  telegram: {
    token_format: 'settings.telegram.tokenInvalid',
    token_refused: 'settings.telegram.problem.tokenRefused',
    not_bot: 'settings.telegram.problem.notBot',
    // Discord-only checks: never sent for Telegram, read as the generic refusal.
    other_app: 'settings.telegram.problem.tokenRefused',
    key_mismatch: 'settings.telegram.problem.tokenRefused',
    channel_hidden: 'settings.telegram.problem.tokenRefused',
  },
  discord: {
    token_format: 'settings.discord.tokenInvalid',
    token_refused: 'settings.discord.problem.tokenRefused',
    not_bot: 'settings.discord.problem.tokenRefused',
    other_app: 'settings.discord.problem.otherApp',
    key_mismatch: 'settings.discord.problem.keyMismatch',
    channel_hidden: 'settings.discord.problem.channelHidden',
  },
};

/**
 * A failed Connect: the cause the host named, else the provider's own refusal ("…_disconnected" on a connect is a
 * refusal, not a lost connection), else the general cause (offline, rate limit…) after "연결 실패".
 */
export function connectFailure(e: unknown, provider: ChatProvider, t: (k: Key, v?: Record<string, string>) => string): string {
  const cause = e instanceof ApiError ? e.detail?.chat : undefined;
  if (cause && CHAT_PROBLEM[provider][cause]) return t(CHAT_PROBLEM[provider][cause]);
  if (e instanceof ApiError && (e.alert === 'telegram_disconnected' || e.alert === 'discord_disconnected')) {
    // The alert's own phrase is for a connection that worked and stopped: never shown for a connect.
    if (e.code === 'rate_limited') return `${t('settings.conn.failed')} · ${t('common.error.rateLimited')}`;
    return t('settings.chat.problem.provider', { provider: provider === 'telegram' ? 'Telegram' : 'Discord' });
  }
  return `${t('settings.conn.failed')} · ${t(errorKey(e))}`;
}

/** Telegram, from no bot to a linked chat (the last step happens after Connect). */
function TelegramGuide() {
  const { t } = useT();
  return (
    <StepGuide
      label={t('settings.telegram.guide')}
      steps={[
        { text: t('settings.telegram.step.open'), link: { label: t('settings.telegram.openBotFather'), url: BOTFATHER_URL } },
        { text: t('settings.telegram.step.newbot'), copy: TELEGRAM_NEW_BOT },
        { text: t('settings.telegram.step.name') },
        { text: t('settings.telegram.step.username'), fact: t('settings.telegram.step.usernameFact') },
        { text: t('settings.telegram.step.token') },
        { text: t('settings.telegram.step.start') },
      ]}
    />
  );
}

/** Discord, from no application to approval buttons (the invite link is built from the Application ID typed below). */
function DiscordGuide({ applicationId }: { applicationId: string }) {
  const { t } = useT();
  const invite = discordInviteUrl(applicationId);
  return (
    <StepGuide
      label={t('settings.discord.guide')}
      steps={[
        { text: t('settings.discord.step.app'), link: { label: t('settings.discord.openPortal'), url: DISCORD_NEW_APP_URL } },
        { text: t('settings.discord.step.ids') },
        { text: t('settings.discord.step.token') },
        {
          text: t('settings.discord.step.invite'),
          fact: invite ? t('settings.discord.invitePermissions') : t('settings.discord.inviteNeedsId'),
          link: { label: t('settings.discord.openInvite'), url: invite },
          more: <span className="text-body-sm text-text-muted">{t('settings.discord.noServer')}</span>,
        },
        { text: t('settings.discord.step.devMode') },
        { text: t('settings.discord.step.copyIds'), fact: t('settings.discord.step.copyIdsFact') },
        { text: t('settings.discord.step.endpoint') },
      ]}
    />
  );
}

/**
 * The Interactions Endpoint URL (approval buttons): right after connecting, and on the connected card any time
 * later, since it is pasted in the Developer Portal by hand. Not a step list: one value and where it goes.
 */
export function DiscordEndpoint({ url }: { url?: string }) {
  const { t } = useT();
  const fetched = useQuery(url ? null : () => host.discordState(), [url]);
  const value = url ?? fetched.data?.interactionsUrl;
  return (
    <div className="flex flex-col gap-inline">
      <span className="text-label font-medium">{t('settings.discord.endpointLabel')}</span>
      {value ? (
        <CopyValue value={value} />
      ) : fetched.error ? (
        <StatusLine
          tone="error"
          action={
            <Button size="sm" onClick={fetched.retry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('settings.discord.endpointFailed')} · {t(errorKey(fetched.error))}
        </StatusLine>
      ) : null}
      <span className="text-caption text-text-muted">{t('settings.discord.interactions')}</span>
    </div>
  );
}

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
                {t('settings.telegram.pressStart')}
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
          <TelegramGuide />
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
              {connectFailure(error, 'telegram', t)}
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
      {result ? <StatusLine tone="success">{t('settings.discord.connected', { bot: result.botName })}</StatusLine> : null}
      {(connected || result) && !editing ? <DiscordEndpoint url={result?.interactionsUrl} /> : null}
      {connected && !editing ? <DiscordApprover /> : null}
      {!connected || editing ? (
        <div className="flex flex-col gap-block">
          <DiscordGuide applicationId={input.applicationId} />
          {/* In the order the guide copies them: Application ID and Public Key (step 2), bot token (3), channel and user IDs (6). */}
          <Field label={t('settings.discord.applicationId')} error={tried && errs.applicationId ? t('settings.discord.idInvalid') : undefined}>
            <Input {...field('applicationId')} inputMode="numeric" />
          </Field>
          <Field label={t('settings.discord.publicKey')} hint={t('settings.discord.publicKeyHint')} error={tried && errs.publicKey ? t('settings.discord.keyInvalid') : undefined}>
            <Input {...field('publicKey')} />
          </Field>
          <Field label={t('settings.discord.botToken')} error={tried && errs.botToken ? t('settings.discord.tokenInvalid') : undefined}>
            <Input {...field('botToken')} type="password" icon={KeyRound} />
          </Field>
          <Field label={t('settings.discord.channelId')} error={tried && errs.channelId ? t('settings.discord.idInvalid') : undefined}>
            <Input {...field('channelId')} inputMode="numeric" />
          </Field>
          {/* Where to copy it is guide step 6; the field says only what leaving it empty does. */}
          <Field label={t('settings.discord.userId')} hint={t('settings.discord.userIdOptional')} error={tried && errs.userId ? t('settings.discord.idInvalid') : undefined}>
            <Input {...field('userId')} inputMode="numeric" />
          </Field>
          {error ? (
            <StatusLine tone="error">
              {connectFailure(error, 'discord', t)}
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
