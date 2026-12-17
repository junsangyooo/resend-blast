import type { AddressEntry, Settings, SettingsPatch } from '@email-blast/api';
import { Button, Checkbox, Field, Input, Switch } from '../../../components/ui';
import { api } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { zoneLabel } from '../../../lib/format';
import { AiConnect } from '../connect/Ai';
import { useSettingsData } from '../data';
import { isTime, parseCount, parseUsd, useSectionForm, type Errors } from '../form';
import { Card, FormBody, SaveBar, SectionFrame, StatusLine } from '../parts';
import { SectionPending } from './Loading';

export interface AiForm {
  draftsEnabled: boolean;
  onArrival: boolean;
  addresses: string[];
  dailyLimit: string;
  dailyUsd: string;
  monthlyUsd: string;
  briefingEnabled: boolean;
  briefingTime: string;
}

const usdText = (n: number | null) => (n === null ? '' : String(n));

export const aiForm = (a: Settings['ai']): AiForm => ({
  draftsEnabled: a.replyDrafts.enabled,
  onArrival: a.replyDrafts.onArrival,
  addresses: a.replyDrafts.addresses,
  dailyLimit: String(a.replyDrafts.dailyLimit),
  dailyUsd: usdText(a.budget.dailyUsd),
  monthlyUsd: usdText(a.budget.monthlyUsd),
  briefingEnabled: a.briefing.enabled,
  briefingTime: a.briefing.time,
});

export function validateAi(f: AiForm): Errors<AiForm> {
  const e: Errors<AiForm> = {};
  const limit = parseCount(f.dailyLimit, 0, 1000);
  if (!limit.ok || limit.value === null) e.dailyLimit = 'settings.ai.dailyLimitRange';
  if (!parseUsd(f.dailyUsd).ok) e.dailyUsd = 'settings.error.usd';
  if (!parseUsd(f.monthlyUsd).ok) e.monthlyUsd = 'settings.error.usd';
  if (!isTime(f.briefingTime)) e.briefingTime = 'settings.error.time';
  return e;
}

export function aiPatch(f: AiForm): SettingsPatch {
  const n = parseCount(f.dailyLimit, 0, 1000);
  const d = parseUsd(f.dailyUsd);
  const m = parseUsd(f.monthlyUsd);
  return {
    ai: {
      replyDrafts: { enabled: f.draftsEnabled, onArrival: f.onArrival, addresses: f.addresses, dailyLimit: n.ok && n.value !== null ? n.value : 0 },
      budget: { dailyUsd: d.ok ? d.value : null, monthlyUsd: m.ok ? m.value : null },
      briefing: { enabled: f.briefingEnabled, time: f.briefingTime },
    },
  };
}

/** Address checkboxes where none checked means all of them. */
export function AddressPicker({ value, onChange, addresses, error, onRetry, allLabel }: { value: string[]; onChange: (v: string[]) => void; addresses: AddressEntry[] | undefined; error: unknown; onRetry: () => void; allLabel: string }) {
  const { t } = useT();
  if (!addresses) {
    if (error)
      return (
        <StatusLine
          tone="error"
          action={
            <Button size="sm" onClick={onRetry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('settings.addresses.loadFailed')} · {t(errorKey(error))}
        </StatusLine>
      );
    return <span className="text-body-sm text-text-muted">{t('common.loading')}</span>;
  }
  const known = new Set(addresses.map((a) => a.address));
  const stale = value.filter((a) => !known.has(a));
  return (
    <div className="flex flex-col gap-inline">
      <span className="text-caption text-text-muted">{value.length ? t('settings.addresses.picked', { n: value.length }) : allLabel}</span>
      <div className="grid grid-cols-2 gap-inline">
        {[...addresses.map((a) => a.address), ...stale].map((a) => (
          <Checkbox key={a} checked={value.includes(a)} label={a} onChange={(on) => onChange(on ? [...value, a] : value.filter((x) => x !== a))} />
        ))}
      </div>
    </div>
  );
}

/** AI: connection (API key or local CLI), reply drafts, budget, morning briefing. */
export function AiSection() {
  const { t } = useT();
  const { settings, patch, connections } = useSettingsData();
  const addresses = useQuery(() => api.addresses(), []);
  const form = useSectionForm<AiForm>(settings.data ? aiForm(settings.data.ai) : undefined, (d) => patch(aiPatch(d)), validateAi);
  const d = form.draft;
  const hasKey = connections.data?.ai.connected === true;
  const tz = settings.data?.workspace.timezone ?? 'UTC';

  return (
    <SectionFrame title={t('settings.section.ai')} actions={d ? <SaveBar form={form} /> : null}>
      <AiConnect />
      {!d ? (
        <SectionPending query={settings} rows={4} />
      ) : (
        <FormBody onSubmit={() => void form.submit()}>
          <Card title={t('settings.ai.drafts')}>
            <Switch checked={d.draftsEnabled} onChange={(v) => form.set({ draftsEnabled: v })} label={t('settings.ai.draftsEnabled')} description={t('settings.ai.draftsFact')} />
            <Switch
              checked={d.onArrival && hasKey}
              disabled={!d.draftsEnabled || !hasKey}
              onChange={(v) => form.set({ onArrival: v })}
              label={t('settings.ai.onArrival')}
              description={hasKey ? t('settings.ai.onArrivalFact') : t('settings.ai.onArrivalNeedsKey')}
            />
            <Field label={t('settings.ai.draftAddresses')}>
              <AddressPicker value={d.addresses} onChange={(v) => form.set({ addresses: v })} addresses={addresses.data} error={addresses.error} onRetry={addresses.retry} allLabel={t('settings.addresses.all')} />
            </Field>
            <Field label={t('settings.ai.dailyLimit')} hint={t('settings.ai.dailyLimitHint')} error={form.errors.dailyLimit ? t(form.errors.dailyLimit) : undefined}>
              <Input inputMode="numeric" className="w-40" value={d.dailyLimit} onChange={(e) => form.set({ dailyLimit: e.target.value })} />
            </Field>
          </Card>
          <Card title={t('settings.ai.budget')} description={t('settings.ai.budgetFact')}>
            <div className="grid grid-cols-2 gap-control">
              <Field label={t('settings.ai.dailyUsd')} hint={t('settings.limit.emptyNone')} error={form.errors.dailyUsd ? t(form.errors.dailyUsd) : undefined}>
                <Input inputMode="decimal" value={d.dailyUsd} placeholder="$" onChange={(e) => form.set({ dailyUsd: e.target.value })} />
              </Field>
              <Field label={t('settings.ai.monthlyUsd')} hint={t('settings.limit.emptyNone')} error={form.errors.monthlyUsd ? t(form.errors.monthlyUsd) : undefined}>
                <Input inputMode="decimal" value={d.monthlyUsd} placeholder="$" onChange={(e) => form.set({ monthlyUsd: e.target.value })} />
              </Field>
            </div>
          </Card>
          <Card title={t('settings.ai.briefing')}>
            <Switch checked={d.briefingEnabled} onChange={(v) => form.set({ briefingEnabled: v })} label={t('settings.ai.briefingEnabled')} description={t('settings.ai.briefingFact')} />
            <Field label={t('settings.ai.briefingTime')} hint={zoneLabel(tz)} error={form.errors.briefingTime ? t(form.errors.briefingTime) : undefined}>
              <Input type="time" className="w-40" value={d.briefingTime} disabled={!d.briefingEnabled} onChange={(e) => form.set({ briefingTime: e.target.value })} />
            </Field>
          </Card>
        </FormBody>
      )}
    </SectionFrame>
  );
}
