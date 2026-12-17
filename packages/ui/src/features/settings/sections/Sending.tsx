import { useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import type { CloudflareLimit, Connections, Settings, SettingsPatch } from '@email-blast/api';
import { Badge, Button, Field, InfoTip, Input, Meter, RadioCards, Select } from '../../../components/ui';
import { api, host } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT, type Key } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { count, dateTime } from '../../../lib/format';
import { ResendConnect } from '../connect/Resend';
import { useSettingsData } from '../data';
import { clampCap, parseCount, useSectionForm, type Errors } from '../form';
import { Card, Facts, FormBody, SaveBar, SectionFrame, StatusLine } from '../parts';
import { SectionPending } from './Loading';

type Mode = Settings['sending']['mode'];

export interface SendingForm {
  mode: Mode;
  /** '' = none. */
  defaultFrom: string;
  defaultFromName: string;
  resendDaily: string;
  resendMonthly: string;
  /** Cloudflare daily cap as typed; '' = Cloudflare's own limit only. */
  cap: string;
}

const text = (n: number | null) => (n === null ? '' : String(n));

export const sendingForm = (s: Settings['sending']): SendingForm => ({
  mode: s.mode,
  defaultFrom: s.defaultFrom ?? '',
  defaultFromName: s.defaultFromName ?? '',
  resendDaily: text(s.resendPlan.daily),
  resendMonthly: text(s.resendPlan.monthly),
  cap: text(s.cloudflareCap),
});

export function validateSending(f: SendingForm, daily: number | null): Errors<SendingForm> {
  const e: Errors<SendingForm> = {};
  if (f.defaultFromName.trim().length > 100) e.defaultFromName = 'settings.error.tooLong';
  if (!parseCount(f.resendDaily).ok) e.resendDaily = 'settings.error.count';
  if (!parseCount(f.resendMonthly).ok) e.resendMonthly = 'settings.error.count';
  if (clampCap(f.cap, daily).invalid) e.cap = 'settings.error.capCount';
  return e;
}

/** The PATCH for a valid form. The cap is clamped to Cloudflare's daily limit (the Worker clamps again). */
export function sendingPatch(f: SendingForm, daily: number | null): SettingsPatch {
  const d = parseCount(f.resendDaily);
  const m = parseCount(f.resendMonthly);
  return {
    sending: {
      mode: f.mode,
      defaultFrom: f.defaultFrom || null,
      defaultFromName: f.defaultFromName.trim() || null,
      resendPlan: { daily: d.ok ? d.value : null, monthly: m.ok ? m.value : null },
      cloudflareCap: clampCap(f.cap, daily).value,
    },
  };
}

/** Why a sending method cannot be picked yet (null = it can). */
export function modeBlocked(mode: Mode, c: Connections | undefined): Key | null {
  if (mode === 'resend' && !c?.resend.connected) return 'settings.sending.needResend';
  if (mode === 'cloudflare' && !c?.cloudflareSending.some((d) => d.enabled)) return 'settings.sending.needCloudflare';
  return null;
}

const MODES: { mode: Mode; title: Key; fact: Key }[] = [
  { mode: 'resend', title: 'settings.sending.mode.resend', fact: 'settings.sending.mode.resendFact' },
  { mode: 'cloudflare', title: 'settings.sending.mode.cloudflare', fact: 'settings.sending.mode.cloudflareFact' },
  { mode: 'none', title: 'settings.sending.mode.none', fact: 'settings.sending.mode.noneFact' },
];

/**
 * 발송: sending method, default sender, Resend connection and plan, Cloudflare limits and the daily cap (D14).
 * Resend not connected: its connect card sits right under the method choice (it unlocks that choice) and the
 * plan limits are asked there; once connected, the limits are edited here and the card moves to the end.
 */
export function SendingSection() {
  const { t, lang } = useT();
  const { settings, patch, connections } = useSettingsData();
  const addresses = useQuery(() => api.addresses(), []);
  const limit = settings.data?.sending.cloudflareLimit ?? null;
  const daily = limit?.daily ?? null;
  const form = useSectionForm<SendingForm>(
    settings.data ? sendingForm(settings.data.sending) : undefined,
    (d) => patch(sendingPatch(d, daily)),
    (d) => validateSending(d, daily),
  );
  const [clamped, setClamped] = useState(false);
  const d = form.draft;
  const resendConnected = connections.data?.resend.connected === true;
  // Not connected (or not known after a failed read): the connect card goes under the method choice.
  const resendTop = connections.data ? !resendConnected : connections.error !== null;

  const capBlur = () => {
    if (!d) return;
    const c = clampCap(d.cap, daily);
    if (c.invalid) return;
    setClamped(c.clamped);
    if (c.text !== d.cap) form.set({ cap: c.text });
  };

  return (
    <SectionFrame title={t('settings.section.sending')} actions={d ? <SaveBar form={form} /> : null}>
      {!d ? (
        <SectionPending query={settings} rows={4} />
      ) : (
        <>
          <FormBody onSubmit={() => void form.submit()}>
            <div className="flex flex-col gap-tight">
              <span className="text-label font-medium">{t('settings.sending.mode')}</span>
              <RadioCards
                label={t('settings.sending.mode')}
                value={d.mode}
                onChange={(mode) => form.set({ mode })}
                items={MODES.map((m) => {
                  const blocked = m.mode === d.mode ? null : modeBlocked(m.mode, connections.data);
                  return { value: m.mode, title: t(m.title), description: t(m.fact), disabled: blocked !== null, note: blocked ? t(blocked) : null };
                })}
              />
            </div>
          </FormBody>
          {resendTop ? <ResendConnect planLine={false} /> : null}
          <FormBody onSubmit={() => void form.submit()}>
            <div className="grid grid-cols-2 gap-control">
              <Field label={t('settings.sending.defaultFrom')} hint={t('settings.sending.defaultFromHint')}>
                <Select value={d.defaultFrom} onChange={(e) => form.set({ defaultFrom: e.target.value })} disabled={addresses.data === undefined}>
                  <option value="">{addresses.error ? t('settings.sending.addressesFailed') : t('settings.sending.noDefault')}</option>
                  {(addresses.data ?? []).map((a) => (
                    <option key={a.address} value={a.address}>
                      {a.name ? `${a.name} <${a.address}>` : a.address}
                    </option>
                  ))}
                  {d.defaultFrom && addresses.data && !addresses.data.some((a) => a.address === d.defaultFrom) ? <option value={d.defaultFrom}>{d.defaultFrom}</option> : null}
                </Select>
              </Field>
              <Field label={t('settings.sending.defaultFromName')} error={form.errors.defaultFromName ? t(form.errors.defaultFromName, { n: 100 }) : undefined}>
                <Input value={d.defaultFromName} placeholder={t('settings.sending.defaultFromNamePlaceholder')} onChange={(e) => form.set({ defaultFromName: e.target.value })} />
              </Field>
            </div>
            {addresses.error ? (
              <StatusLine
                tone="error"
                action={
                  <Button size="sm" onClick={addresses.retry}>
                    {t('common.retry')}
                  </Button>
                }
              >
                {t('settings.sending.addressesFailed')} · {t(errorKey(addresses.error))}
              </StatusLine>
            ) : null}

            {resendConnected ? (
            <Card title={t('settings.sending.resendPlan')} description={t('settings.sending.resendPlanHint')}>
              <div className="grid grid-cols-2 gap-control">
                <Field label={t('settings.resend.daily')} hint={t('settings.limit.emptyNone')} error={form.errors.resendDaily ? t(form.errors.resendDaily) : undefined}>
                  <Input inputMode="numeric" value={d.resendDaily} onChange={(e) => form.set({ resendDaily: e.target.value })} />
                </Field>
                <Field label={t('settings.resend.monthly')} hint={t('settings.limit.emptyNone')} error={form.errors.resendMonthly ? t(form.errors.resendMonthly) : undefined}>
                  <Input inputMode="numeric" value={d.resendMonthly} onChange={(e) => form.set({ resendMonthly: e.target.value })} />
                </Field>
              </div>
            </Card>
            ) : null}

            <CloudflareLimits limit={limit}>
              <Field
                label={
                  <span className="inline-flex items-center gap-tight">
                    {t('settings.sending.cap')}
                    <InfoTip label={t('settings.sending.capInfoLabel')} align="start">
                      {t('settings.sending.capInfo')}
                    </InfoTip>
                  </span>
                }
                hint={daily !== null ? t('settings.sending.capHint', { n: count(daily, lang) }) : t('settings.sending.capHintUnknown')}
                error={form.errors.cap ? t(form.errors.cap) : undefined}
              >
                <Input
                  inputMode="numeric"
                  value={d.cap}
                  className="w-48"
                  placeholder={daily !== null ? String(daily) : ''}
                  onChange={(e) => {
                    setClamped(false);
                    form.set({ cap: e.target.value });
                  }}
                  onBlur={capBlur}
                />
              </Field>
              {clamped && daily !== null ? <StatusLine tone="warning">{t('settings.sending.capClamped', { n: count(daily, lang) })}</StatusLine> : null}
            </CloudflareLimits>
          </FormBody>
          {resendConnected ? <ResendConnect planLine={false} /> : null}
        </>
      )}
    </SectionFrame>
  );
}

/** Cloudflare Email Sending limits as last read, with "한도 새로고침" (reads Cloudflare and clamps the cap). */
function CloudflareLimits({ limit, children }: { limit: CloudflareLimit | null; children: ReactNode }) {
  const { t, lang } = useT();
  const { settings } = useSettingsData();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const refresh = async () => {
    setBusy(true);
    setError(null);
    try {
      await host.refreshLimits();
      settings.retry();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const unknown = t('settings.limit.unknown');
  return (
    <Card
      title={t('settings.sending.cloudflare')}
      status={limit?.recipientMode === 'verified_only' ? <Badge tone="warning">{t('settings.sending.verifiedOnly')}</Badge> : null}
      actions={
        <Button size="sm" icon={RefreshCw} onClick={() => void refresh()} loading={busy}>
          {t('settings.sending.refreshLimits')}
        </Button>
      }
    >
      <Facts
        rows={[
          [t('settings.sending.dailyLimit'), limit?.daily != null ? t('settings.limit.perDay', { n: count(limit.daily, lang) }) : unknown],
          [
            t('settings.sending.sentNow'),
            limit?.sent != null && limit.quota ? `${count(limit.sent, lang)} / ${count(limit.quota.value, lang)}${limit.resetsAt ? ` · ${t('settings.sending.resets', { at: dateTime(limit.resetsAt, lang) })}` : ''}` : unknown,
          ],
          [
            t('settings.sending.recipients'),
            limit?.recipientMode === 'verified_only' ? t('settings.sending.recipientsVerified') : limit?.recipientMode === 'arbitrary' ? t('settings.sending.recipientsAny') : unknown,
          ],
          [t('settings.sending.checkedAt'), limit ? dateTime(limit.fetchedAt, lang) : t('settings.sending.neverChecked')],
        ]}
      />
      {limit?.sent != null && limit.quota ? <Meter label={t('settings.sending.sentNow')} value={limit.sent} max={limit.quota.value} /> : null}
      {limit?.recipientMode === 'verified_only' ? <StatusLine tone="warning">{t('settings.sending.verifiedOnlyFact')}</StatusLine> : null}
      {error ? (
        <StatusLine tone="error">
          {t('settings.sending.refreshFailed')} · {t(errorKey(error))}
        </StatusLine>
      ) : null}
      {children}
    </Card>
  );
}
