import { useMemo } from 'react';
import type { Settings } from '@email-blast/api';
import { Field, Input, Select } from '../../../components/ui';
import { zoneList } from '../../../lib/format';
import { useT, type Lang } from '../../../lib/i18n';
import { useSettingsData } from '../data';
import { useSectionForm, type Errors } from '../form';
import { FormBody, SaveBar, SectionFrame } from '../parts';
import { SectionPending } from './Loading';

type WorkspaceForm = Settings['workspace'];

export function validateWorkspace(f: WorkspaceForm): Errors<WorkspaceForm> {
  return f.name.trim().length > 100 ? { name: 'settings.error.tooLong' } : {};
}

/** 일반: workspace name, time zone, language (the screen's and the Worker's: briefings, AI replies). */
export function GeneralSection() {
  const { t, setLang } = useT();
  const { settings, patch } = useSettingsData();
  const form = useSectionForm<WorkspaceForm>(settings.data?.workspace, async (d) => {
    await patch({ workspace: { name: d.name.trim(), timezone: d.timezone, language: d.language } });
    setLang(d.language);
  }, validateWorkspace);
  const zones = useMemo(() => zoneList(form.draft?.timezone ?? 'UTC'), [form.draft?.timezone]);
  const d = form.draft;

  return (
    <SectionFrame title={t('settings.section.workspace')} actions={d ? <SaveBar form={form} /> : null}>
      {!d ? (
        <SectionPending query={settings} rows={3} />
      ) : (
        <FormBody onSubmit={() => void form.submit()}>
          <Field label={t('settings.workspace.name')} hint={t('settings.workspace.nameHint')} error={form.errors.name ? t(form.errors.name, { n: 100 }) : undefined}>
            <Input value={d.name} maxLength={120} placeholder={t('settings.workspace.namePlaceholder')} onChange={(e) => form.set({ name: e.target.value })} />
          </Field>
          <Field label={t('settings.workspace.timezone')} hint={t('settings.workspace.timezoneHint')}>
            <Select value={d.timezone} onChange={(e) => form.set({ timezone: e.target.value })}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('settings.workspace.language')} hint={t('settings.workspace.languageHint')}>
            <Select value={d.language} onChange={(e) => form.set({ language: e.target.value as Lang })}>
              <option value="ko">한국어</option>
              <option value="en">English</option>
            </Select>
          </Field>
        </FormBody>
      )}
    </SectionFrame>
  );
}
