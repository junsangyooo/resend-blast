import { useState } from 'react';
import { ExternalLink, KeyRound } from 'lucide-react';
import { RESEND_FREE_PLAN, isResendKey } from '@email-blast/api';
import { Badge, Button, ConfirmDialog, Field, Input, Select } from '../../../components/ui';
import { host, openExternal } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT } from '../../../lib/i18n';
import { count } from '../../../lib/format';
import { useReloadAfterConnect, useSettingsData } from '../data';
import { parseCount } from '../form';
import { Card, ConnectionAlert, StatusLine } from '../parts';

/** Resend's free plan (structure-draft §3): the preset most people pick. Other plans are typed in. */
export const RESEND_FREE = RESEND_FREE_PLAN;
const RESEND_KEYS_URL = 'https://resend.com/api-keys';

export { isResendKey };

export interface PlanInput {
  daily: string;
  monthly: string;
}

/** Plan fields → the contract's limits ('' = no limit). null when a field is not a whole number 1–100,000,000. */
export function parsePlan(p: PlanInput): { daily: number | null; monthly: number | null } | null {
  const d = parseCount(p.daily);
  const m = parseCount(p.monthly);
  return d.ok && m.ok ? { daily: d.value, monthly: m.value } : null;
}

/**
 * Resend: key + plan limits (Resend has no limits API, so the person picks the plan). Connected: domains and
 * their verification, change key, disconnect. Connecting also picks Resend as the sending method (host).
 * `planLine`: show the saved limits once connected (off where the screen edits them itself: Settings › Sending).
 */
export function ResendConnect({ onConnected, planLine = true }: { onConnected?: () => void; planLine?: boolean }) {
  const { t, lang } = useT();
  const { connections, settings } = useSettingsData();
  const reload = useReloadAfterConnect();
  const state = connections.data?.resend;
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  const [preset, setPreset] = useState<'free' | 'custom'>('free');
  const [plan, setPlan] = useState<PlanInput>({ daily: String(RESEND_FREE.daily), monthly: String(RESEND_FREE.monthly) });
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  const keyOk = isResendKey(key);
  const parsedPlan = preset === 'free' ? { ...RESEND_FREE } : parsePlan(plan);

  const connect = async () => {
    setTried(true);
    if (!keyOk || !parsedPlan || busy) return;
    setBusy(true);
    setError(null);
    try {
      await host.connectResend({ key: key.trim(), plan: parsedPlan });
      setKey('');
      setEditing(false);
      setTried(false);
      reload();
      onConnected?.();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const connected = state?.connected === true;
  const savedPlan = settings.data?.sending.resendPlan;
  const showForm = !connected || editing;

  return (
    <Card
      title="Resend"
      status={connected ? <Badge tone="success">{t('settings.conn.connected')}</Badge> : state ? <Badge>{t('settings.conn.notConnected')}</Badge> : null}
      description={t('settings.resend.description')}
      actions={
        connected && !editing ? (
          <>
            <Button size="sm" onClick={() => setEditing(true)}>
              {t('settings.resend.changeKey')}
            </Button>
            <Button size="sm" onClick={() => setDisconnecting(true)}>
              {t('settings.conn.disconnect')}
            </Button>
          </>
        ) : null
      }
    >
      {connected && state ? (
        <div className="flex flex-col gap-tight text-body-sm">
          <ConnectionAlert alert={state.alert} />
          {state.domains.length ? (
            <ul className="flex flex-wrap gap-inline">
              {state.domains.map((d) => (
                <li key={d.name}>
                  <Badge tone={d.verified ? 'success' : 'warning'}>
                    {d.name} · {d.verified ? t('settings.resend.verified') : t('settings.resend.unverified')}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : (
            <StatusLine tone="warning">{t('settings.resend.noDomains')}</StatusLine>
          )}
          {planLine && savedPlan ? (
            <span className="text-caption text-text-muted">
              {t('settings.resend.planLine', {
                daily: savedPlan.daily === null ? t('settings.limit.none') : count(savedPlan.daily, lang),
                monthly: savedPlan.monthly === null ? t('settings.limit.none') : count(savedPlan.monthly, lang),
              })}
            </span>
          ) : null}
        </div>
      ) : null}

      {showForm ? (
        <div className="flex flex-col gap-block">
          <Field
            label={t('settings.resend.key')}
            hint={
              <span className="flex flex-wrap items-center gap-x-inline">
                {t('settings.resend.keyHint')}
                <button type="button" className="inline-flex items-center gap-tight font-medium text-accent-hover hover:underline" onClick={() => openExternal(RESEND_KEYS_URL)}>
                  {t('settings.resend.keysPage')}
                  <ExternalLink size={12} aria-hidden />
                </button>
              </span>
            }
            error={tried && !keyOk ? t('settings.resend.keyInvalid') : undefined}
          >
            <Input
              icon={KeyRound}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              placeholder="re_…"
              className="font-code"
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void connect()}
            />
          </Field>
          <Field label={t('settings.resend.plan')} hint={t('settings.resend.planHint')}>
            <Select value={preset} onChange={(e) => setPreset(e.target.value as 'free' | 'custom')}>
              <option value="free">{t('settings.resend.planFree', { daily: count(RESEND_FREE.daily, lang), monthly: count(RESEND_FREE.monthly, lang) })}</option>
              <option value="custom">{t('settings.resend.planCustom')}</option>
            </Select>
          </Field>
          {preset === 'custom' ? (
            <div className="grid grid-cols-2 gap-control">
              <Field label={t('settings.resend.daily')} hint={t('settings.limit.emptyNone')} error={tried && !parseCount(plan.daily).ok ? t('settings.error.count') : undefined}>
                <Input inputMode="numeric" value={plan.daily} onChange={(e) => setPlan({ ...plan, daily: e.target.value })} />
              </Field>
              <Field label={t('settings.resend.monthly')} hint={t('settings.limit.emptyNone')} error={tried && !parseCount(plan.monthly).ok ? t('settings.error.count') : undefined}>
                <Input inputMode="numeric" value={plan.monthly} onChange={(e) => setPlan({ ...plan, monthly: e.target.value })} />
              </Field>
            </div>
          ) : null}
          {error ? (
            <StatusLine tone="error">
              {t('settings.conn.failed')} · {t(errorKey(error))}
            </StatusLine>
          ) : null}
          <div className="flex gap-inline">
            <Button onClick={() => void connect()} loading={busy}>
              {t('settings.resend.connect')}
            </Button>
            {editing ? (
              <Button onClick={() => setEditing(false)} disabled={busy}>
                {t('common.cancel')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={disconnecting}
        onClose={() => setDisconnecting(false)}
        title={t('settings.resend.disconnectTitle')}
        description={t('settings.resend.disconnectText')}
        confirmLabel={t('settings.conn.disconnect')}
        onConfirm={async () => {
          await host.disconnectResend();
          reload();
        }}
      />
    </Card>
  );
}
