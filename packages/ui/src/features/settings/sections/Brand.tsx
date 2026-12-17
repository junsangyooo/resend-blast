import type { Settings } from '@email-blast/api';
import { Field, Input, Textarea } from '../../../components/ui';
import { useT } from '../../../lib/i18n';
import { useSettingsData } from '../data';
import { isEmail, isHexColor, isHttpsUrl, useSectionForm, type Errors } from '../form';
import { FormBody, SaveBar, SectionFrame } from '../parts';
import { SectionPending } from './Loading';

/** The form edits the logo URL as text ('' = none). */
export interface BrandForm {
  companyName: string;
  color: string;
  logoUrl: string;
  footerText: string;
  postalAddress: string;
  contactEmail: string;
}

export const brandForm = (b: Settings['brand']): BrandForm => ({ ...b, logoUrl: b.logoUrl ?? '' });

export function validateBrand(f: BrandForm): Errors<BrandForm> {
  const e: Errors<BrandForm> = {};
  if (f.companyName.trim().length > 200) e.companyName = 'settings.error.tooLong';
  if (!isHexColor(f.color.trim())) e.color = 'settings.error.color';
  if (f.logoUrl.trim() && !isHttpsUrl(f.logoUrl.trim())) e.logoUrl = 'settings.error.httpsUrl';
  if (f.footerText.length > 2000) e.footerText = 'settings.error.tooLong';
  if (f.postalAddress.length > 500) e.postalAddress = 'settings.error.tooLong';
  if (f.contactEmail.trim() && !isEmail(f.contactEmail.trim())) e.contactEmail = 'settings.error.email';
  return e;
}

const LIMIT: Partial<Record<keyof BrandForm, number>> = { companyName: 200, footerText: 2000, postalAddress: 500 };

/** 브랜드: what bulk emails show (company, color, logo, footer, postal address, contact). */
export function BrandSection() {
  const { t } = useT();
  const { settings, patch } = useSettingsData();
  const form = useSectionForm<BrandForm>(
    settings.data ? brandForm(settings.data.brand) : undefined,
    (d) =>
      patch({
        brand: {
          companyName: d.companyName.trim(),
          color: d.color.trim(),
          logoUrl: d.logoUrl.trim() || null,
          footerText: d.footerText,
          postalAddress: d.postalAddress,
          contactEmail: d.contactEmail.trim(),
        },
      }),
    validateBrand,
  );
  const d = form.draft;
  const err = (k: keyof BrandForm) => {
    const key = form.errors[k];
    return key ? t(key, { n: LIMIT[k] ?? 0 }) : undefined;
  };

  return (
    <SectionFrame title={t('settings.section.brand')} description={t('settings.brand.description')} actions={d ? <SaveBar form={form} /> : null}>
      {!d ? (
        <SectionPending query={settings} rows={6} />
      ) : (
        <FormBody onSubmit={() => void form.submit()}>
          <Field label={t('settings.brand.companyName')} error={err('companyName')}>
            <Input value={d.companyName} placeholder={t('settings.brand.companyNamePlaceholder')} onChange={(e) => form.set({ companyName: e.target.value })} />
          </Field>
          <Field label={t('settings.brand.color')} hint={t('settings.brand.colorHint')} error={err('color')}>
            <div className="flex items-center gap-inline">
              <span className="relative shrink-0">
                <input
                  type="color"
                  aria-label={t('settings.brand.colorPicker')}
                  value={isHexColor(d.color) ? d.color : '#000000'}
                  onChange={(e) => form.set({ color: e.target.value.toUpperCase() })}
                  className="block h-[38px] w-12 cursor-pointer rounded-control border border-border-default bg-bg-default p-tight"
                />
                {/* Not a color yet: a neutral swatch, never a black one that looks chosen. */}
                {!isHexColor(d.color) ? <span aria-hidden className="pointer-events-none absolute inset-[5px] rounded-[3px] border border-dashed border-text-muted bg-bg-subtle" /> : null}
              </span>
              <Input value={d.color} maxLength={7} className="w-40 font-code" onChange={(e) => form.set({ color: e.target.value })} />
            </div>
          </Field>
          <Field label={t('settings.brand.logoUrl')} hint={t('settings.brand.logoUrlHint')} error={err('logoUrl')}>
            <Input value={d.logoUrl} inputMode="url" placeholder="https://example.com/logo.png" onChange={(e) => form.set({ logoUrl: e.target.value })} />
          </Field>
          {d.logoUrl && isHttpsUrl(d.logoUrl.trim()) ? (
            <div className="flex items-center gap-control rounded-card border border-border-default p-control">
              <span className="text-caption text-text-muted">{t('settings.brand.logoPreview')}</span>
              <img src={d.logoUrl.trim()} alt="" className="max-h-10 max-w-[200px] object-contain" referrerPolicy="no-referrer" />
            </div>
          ) : null}
          <Field label={t('settings.brand.footerText')} hint={t('settings.brand.footerTextHint')} error={err('footerText')}>
            <Textarea value={d.footerText} rows={3} onChange={(e) => form.set({ footerText: e.target.value })} />
          </Field>
          <Field label={t('settings.brand.postalAddress')} hint={t('settings.brand.postalAddressHint')} error={err('postalAddress')}>
            <Input value={d.postalAddress} onChange={(e) => form.set({ postalAddress: e.target.value })} />
          </Field>
          <Field label={t('settings.brand.contactEmail')} error={err('contactEmail')}>
            <Input value={d.contactEmail} type="email" placeholder={t('settings.brand.contactEmailPlaceholder')} onChange={(e) => form.set({ contactEmail: e.target.value })} />
          </Field>
        </FormBody>
      )}
    </SectionFrame>
  );
}
