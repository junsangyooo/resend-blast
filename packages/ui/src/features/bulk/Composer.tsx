import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { AlertTriangle, ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import type { Limits, ListSummary, MailPurpose, SendPreview, SenderOption, Settings, TemplateSummary } from '@email-blast/api';
import { purposeSubject } from '@email-blast/core/unsub-footer';
import { Badge, Button, Checkbox, ErrorState, Field, Input, RadioCards, Select, Skeleton, Switch, Textarea, buttonClasses, cx, useToast } from '../../components/ui';
import { api, openExternal } from '../../lib/api';
import { useT, type Key } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { count, dateTime, zoneLabel, zoneList } from '../../lib/format';
import { AutoFooter } from './AutoFooter';
import { ConfirmSend } from './ConfirmSend';
import { LimitBars } from './LimitBars';
import { LimitsUnknown, PlanBlocked } from './PlanBlocked';
import {
  STEPS, bulkBlockedByPlan, bulkPlanLock, canPreview, cloudflareCapUnset, excludedEmails, previewKey, shortZone, shownWarnings, toSendInput, validateForm, zoneDiffers,
  type BulkForm, type FormProblem, type Step,
} from './form';
import { useLimits, usePreview } from './useSendCheck';

/** Cloudflare's service-specific terms for the developer platform (Email Sending's terms live there). */
const CF_TERMS_URL = 'https://www.cloudflare.com/service-specific-terms-developer-platform/';

interface Props {
  settings: Settings;
  senders: SenderOption[];
  templates: TemplateSummary[];
  lists: ListSummary[];
  initial: BulkForm;
  /** Settings changed on the Worker (limits read again); reload them. */
  onSettingsStale: () => void;
}

type Blocker =
  | { kind: 'plan' }
  | { kind: 'limits_unknown' }
  | { kind: 'form'; step: Step; problem: FormProblem }
  | { kind: 'cap_unset' }
  | { kind: 'preview' }
  | { kind: 'nothing' };


/** One page, numbered sections, a fixed summary on the right (S07). Nothing is sent before the confirm step. */
export function Composer({ settings, senders, templates, lists, initial, onSettingsStale }: Props) {
  const { t, lang } = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const mode = settings.sending.mode === 'none' ? 'resend' : settings.sending.mode;
  const [form, setForm] = useState<BulkForm>(initial);
  const [preparing, setPreparing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [showFlagged, setShowFlagged] = useState(false);
  const patch = (p: Partial<BulkForm>) => setForm((f) => ({ ...f, ...p }));

  const limits = useLimits(settings.sending.mode, onSettingsStale);
  const check = validateForm(form, { mode, senders, now: Date.now() });
  const key = previewKey(form);
  const ready = canPreview(check);
  // Rebuilt only when what the preview depends on changes (the key), not on every keystroke elsewhere; the fields the
  // key leaves out (type, transactional tick) do not change the counts, and the send itself reads the form afresh.
  const input = useMemo(() => (ready ? toSendInput(form) : null), [key, ready]);
  const preview = usePreview(input, key);
  const current = preview.result && preview.result.key === key ? preview.result : null;
  const data = current && 'data' in current ? current.data : null;

  const template = templates.find((x) => x.id === form.templateId);
  // The full email (HTML and text) for the footer preview: the same core helper as the send decides it.
  const content = useQuery(form.templateId ? () => api.getTemplate(form.templateId) : null, [form.templateId]);
  const capUnset = cloudflareCapUnset(settings);
  // Workers Free: only verified addresses receive, so the whole feature is locked (B1). A plan never read locks it
  // too: the Worker does not take unknown as paid.
  const lock = bulkPlanLock(settings, data);
  const planBlocked = lock === 'plan';
  const firstProblem = check.first ? check.problems[check.first]![0] : null;
  const blocker: Blocker | null = planBlocked
    ? { kind: 'plan' }
    : lock === 'limits_unknown'
      ? { kind: 'limits_unknown' }
      : check.first
        ? { kind: 'form', step: check.first, problem: firstProblem! }
        : capUnset
          ? { kind: 'cap_unset' }
          : !data
            ? { kind: 'preview' }
            : data.willSend === 0
              ? { kind: 'nothing' }
              : null;

  /** Fresh limits (Cloudflare), then a fresh count, then the confirm step. */
  const prepare = async () => {
    setPreparing(true);
    try {
      if (!limits.fresh()) await limits.refresh();
      const fresh = await preview.run();
      if (fresh.willSend > 0 && !bulkBlockedByPlan(settings, fresh)) setConfirming(true);
    } catch {
      // The failed count shows in section 2 with a retry.
    } finally {
      setPreparing(false);
    }
  };

  /** "Refresh limits": Cloudflare's limits read again through the host (the settings reload with the plan), then a fresh count. */
  const refreshLimits = async () => {
    await limits.refresh();
    if (input) await preview.run().catch(() => undefined);
  };

  const warnings = data ? shownWarnings(data, form).filter((w) => w !== 'cf_paid_required' && w !== 'transactional_required') : [];
  const stepNo = (s: Step) => STEPS.indexOf(s) + 1;
  const purposeItems: { value: MailPurpose; title: string; description: string; disabled?: boolean }[] = [
    { value: 'notice', title: t('bulk.purpose.notice'), description: t('bulk.purpose.notice.hint') },
    { value: 'ad', title: t('bulk.purpose.ad'), description: t('bulk.purpose.ad.hint'), disabled: mode === 'cloudflare' },
  ];
  // The schedule in the chosen zone, plus this computer's wall clock when the two read differently (M2).
  const atDate = check.at ? new Date(check.at) : null;
  const otherZone = atDate !== null && zoneDiffers(form.timezone, atDate);
  const scheduleLabel = (at: string) =>
    otherZone ? t('bulk.submit.laterZone', { at: dateTime(at, lang, form.timezone), zone: shortZone(form.timezone, new Date(at)) }) : t('bulk.submit.later', { at: dateTime(at, lang, form.timezone) });
  const problemText = (p: FormProblem) => t(`bulk.problem.${p}` as Key);
  const inline = (step: Step, only: FormProblem[]) => (check.problems[step] ?? []).filter((p) => only.includes(p));
  const excluded = excludedEmails(form.excludeText);
  const chosenSender = senders.find((s) => s.address === form.from);

  return (
    <div className="flex min-h-0 flex-1">
      <div className="min-w-0 flex-1 overflow-y-auto px-section py-block">
        <div className="mx-auto flex max-w-[760px] flex-col gap-block">
          <Section step="email" n={1} title={t('bulk.step.email')}>
            {templates.length === 0 ? (
              <EmptyLine text={t('bulk.email.empty')} to={paths.emails()} action={t('bulk.email.create')} />
            ) : (
              <>
                <Field label={t('bulk.email.label')}>
                  <Select value={form.templateId} onChange={(e) => patch({ templateId: e.target.value })}>
                    <option value="" disabled>
                      {t('bulk.email.placeholder')}
                    </option>
                    {templates.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                {template ? (
                  <div className="flex min-w-0 items-center gap-inline text-body-sm">
                    <span className="min-w-0 flex-1 truncate text-text-muted" title={template.subject}>
                      {t('bulk.email.subject', { subject: (form.purpose ? purposeSubject(template.subject, form.purpose) : template.subject) || '—' })}
                    </span>
                    <Link to={paths.emails(template.id)} className="shrink-0 text-label text-accent-default hover:underline">
                      {t('bulk.email.open')}
                    </Link>
                  </div>
                ) : null}
                <Field label={t('bulk.name.label')} hint={t('bulk.name.hint')}>
                  <Input value={form.name} maxLength={200} placeholder={template?.name} onChange={(e) => patch({ name: e.target.value })} />
                </Field>
              </>
            )}
          </Section>

          <Section step="recipients" n={2} title={t('bulk.step.recipients')}>
            {lists.length === 0 ? (
              <EmptyLine text={t('bulk.lists.empty')} to={paths.lists()} action={t('bulk.lists.create')} />
            ) : (
              <>
                <ListPicker
                  label={t('bulk.lists.label')}
                  lists={lists.filter((l) => !form.excludeListIds.includes(l.id))}
                  value={form.listIds}
                  onChange={(ids) => patch({ listIds: ids, excludeListIds: form.excludeListIds.filter((x) => !ids.includes(x)) })}
                />
                {lists.length > form.listIds.length && form.listIds.length > 0 ? (
                  <ListPicker
                    label={t('bulk.exclude.label')}
                    lists={lists.filter((l) => !form.listIds.includes(l.id))}
                    value={form.excludeListIds}
                    onChange={(ids) => patch({ excludeListIds: ids })}
                  />
                ) : null}
              </>
            )}
            <Field
              label={t('bulk.excludeEmails.label')}
              hint={excluded.emails.length ? t('bulk.excludeEmails.count', { n: count(excluded.emails.length, lang) }) : t('bulk.excludeEmails.hint')}
              error={inline('recipients', ['exclude_invalid']).map(problemText)[0]}
            >
              <Textarea rows={2} value={form.excludeText} placeholder={t('bulk.excludeEmails.placeholder')} onChange={(e) => patch({ excludeText: e.target.value })} />
            </Field>
            <Switch checked={form.skipPrior} onChange={(v) => patch({ skipPrior: v })} label={t('bulk.skipPrior.label')} description={t('bulk.skipPrior.hint')} />
            <Counts state={!input ? 'waiting' : data ? 'ready' : current && 'error' in current ? 'error' : 'loading'} preview={data} error={current && 'error' in current ? current.error : null} onRetry={() => void preview.run().catch(() => undefined)} />
          </Section>

          <Section step="sender" n={3} title={t('bulk.step.sender')}>
            {senders.length === 0 ? (
              <EmptyLine text={t('bulk.from.none')} to={paths.settings('addresses')} action={t('bulk.from.add')} />
            ) : (
              <Field label={t('bulk.from.label')} error={inline('sender', ['from_blocked']).map(problemText)[0]}>
                <Select
                  value={form.from}
                  onChange={(e) => {
                    const next = senders.find((s) => s.address === e.target.value);
                    const autoName = !form.fromName.trim() || form.fromName === (chosenSender?.name ?? settings.sending.defaultFromName ?? '');
                    patch({ from: e.target.value, fromName: autoName ? (next?.name ?? form.fromName) : form.fromName });
                  }}
                >
                  <option value="" disabled>
                    {t('bulk.from.placeholder')}
                  </option>
                  {senders.map((s) => (
                    <option key={s.address} value={s.address} disabled={!s.canSend}>
                      {s.canSend ? s.address : t('bulk.from.blocked', { address: s.address })}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <div className="grid grid-cols-2 gap-control">
              <Field label={t('bulk.fromName.label')}>
                <Input value={form.fromName} maxLength={200} onChange={(e) => patch({ fromName: e.target.value })} />
              </Field>
              <Field label={t('bulk.replyTo.label')} hint={t('bulk.replyTo.hint')} error={inline('sender', ['reply_to']).map(problemText)[0]}>
                <Input type="email" value={form.replyTo} maxLength={320} placeholder={form.from || undefined} onChange={(e) => patch({ replyTo: e.target.value })} />
              </Field>
            </div>
          </Section>

          <Section step="check" n={4} title={t('bulk.step.check')}>
            <div className="flex flex-col gap-tight">
              <span id="bulk-purpose-label" className="text-label font-medium">
                {t('bulk.purpose.label')}
              </span>
              <RadioCards label={t('bulk.purpose.label')} size="sm" items={purposeItems} value={form.purpose || null} onChange={(v) => patch({ purpose: v })} />
              {mode === 'cloudflare' ? (
                <p className="text-caption text-text-muted">
                  {t('bulk.purpose.adBlocked')} ·{' '}
                  <Link to={paths.settings('sending')} className="font-medium text-accent-default hover:underline">
                    {t('settings.link.sending')}
                  </Link>
                </p>
              ) : null}
              {inline('check', ['ad_needs_resend']).map((p) => (
                <p key={p} role="alert" className="text-body-sm text-status-error">
                  {problemText(p)}
                </p>
              ))}
              {form.purpose ? <AutoFooter purpose={form.purpose} template={content.data} /> : null}
            </div>
            {mode === 'cloudflare' ? (
              <div className="flex flex-col gap-control rounded-control bg-bg-subtle p-control">
                <div className="flex items-center gap-inline">
                  <p className="text-label font-medium">{t('bulk.terms.title')}</p>
                  <button
                    type="button"
                    onClick={() => openExternal(CF_TERMS_URL)}
                    className="ml-auto inline-flex items-center gap-tight text-caption font-medium text-accent-default hover:underline"
                  >
                    {t('bulk.terms.full')}
                    <ExternalLink size={12} aria-hidden />
                  </button>
                </div>
                <ul className="flex list-disc flex-col gap-hair pl-block text-body-sm text-text-muted">
                  <li>{t('bulk.terms.1')}</li>
                  <li>{t('bulk.terms.2')}</li>
                  <li>{t('bulk.terms.3')}</li>
                </ul>
                <p className="text-body-sm font-medium">{t('bulk.terms.newsletter')}</p>
                {planBlocked ? (
                  <p className="text-body-sm font-medium text-status-error">
                    {t('bulk.verifiedOnly')} · {t('bulk.problem.cf_free')}
                  </p>
                ) : null}
                <Checkbox checked={form.transactional} onChange={(v) => patch({ transactional: v })} label={t('bulk.transactional.label')} description={t('bulk.transactional.hint')} />
              </div>
            ) : null}
            <Rates limits={limits.data} />
            {warnings.length ? (
              <ul aria-label={t('bulk.warnings')} className="flex flex-col gap-tight">
                {warnings.map((w) => (
                  <li key={w} className="flex items-start gap-inline text-body-sm text-status-warning">
                    <AlertTriangle size={16} strokeWidth={1.75} className="mt-[2px] shrink-0" aria-hidden />
                    <span>
                      {t(`bulk.warning.${w}`, { n: count(w === 'over_cap' ? data!.skipped.overCap : data!.alreadyReceived, lang) })}
                      {w === 'already_received' ? ` · ${form.skipPrior ? t('bulk.prior.skipped') : t('bulk.prior.included')}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            {data && data.flagged.length ? (
              <div className="flex flex-col gap-tight">
                <button
                  type="button"
                  aria-expanded={showFlagged}
                  onClick={() => setShowFlagged((v) => !v)}
                  className="flex items-center gap-tight self-start rounded-control text-label font-medium hover:text-accent-default"
                >
                  {showFlagged ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
                  {t('bulk.flagged.title', { n: count(data.flagged.length, lang) })}
                </button>
                {showFlagged ? (
                  <ul className="max-h-[200px] overflow-y-auto rounded-control border border-border-default">
                    {data.flagged.map((f) => (
                      <li key={`${f.reason}:${f.email}`} className="flex items-center gap-inline border-b border-border-default px-control py-tight text-body-sm last:border-b-0">
                        <span className="min-w-0 flex-1 truncate" title={f.email}>
                          {f.email || '—'}
                        </span>
                        <Badge tone={f.reason === 'invalid' ? 'warning' : 'neutral'}>{t(`bulk.flagged.reason.${f.reason}`)}</Badge>
                      </li>
                    ))}
                    {data.flagged.length >= 1000 ? <li className="px-control py-tight text-caption text-text-muted">{t('bulk.flagged.more')}</li> : null}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </Section>

          <Section step="when" n={5} title={t('bulk.step.when')}>
            <fieldset className="flex gap-block">
              <legend className="sr-only">{t('bulk.step.when')}</legend>
              {(['now', 'later'] as const).map((w) => (
                <label key={w} className="flex items-center gap-inline text-body-sm">
                  <input type="radio" name="bulk-when" checked={form.when === w} onChange={() => patch({ when: w })} className="size-4 accent-accent-default" />
                  {w === 'now' ? t('bulk.when.now') : t('bulk.when.later')}
                </label>
              ))}
            </fieldset>
            {form.when === 'later' ? (
              <>
                <div className="grid grid-cols-[180px_160px_minmax(0,1fr)] gap-control">
                  <Field label={t('bulk.when.date')}>
                    <Input type="date" value={form.date} onChange={(e) => patch({ date: e.target.value })} />
                  </Field>
                  <Field label={t('bulk.when.time')}>
                    <Input type="time" value={form.time} onChange={(e) => patch({ time: e.target.value })} />
                  </Field>
                  <Field label={t('bulk.when.zone')}>
                    <Select value={form.timezone} onChange={(e) => patch({ timezone: e.target.value })}>
                      {zoneList(form.timezone).map((z) => (
                        <option key={z} value={z}>
                          {zoneLabel(z)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                {inline('when', ['schedule_invalid', 'too_soon', 'too_far']).map((p) => (
                  <p key={p} role="alert" className="text-body-sm text-status-error">
                    {problemText(p)}
                  </p>
                ))}
              </>
            ) : null}
            <p className="text-caption text-text-muted">{t('bulk.when.fixed')}</p>
          </Section>
        </div>
      </div>

      <aside aria-label={t('bulk.summary.title')} className="flex w-[320px] shrink-0 flex-col gap-section overflow-y-auto border-l border-border-default bg-bg-subtle p-block">
        <section className="flex flex-col gap-control">
          <h2 className="text-label font-semibold text-text-muted">{t('bulk.limit.title')}</h2>
          {limits.error ? (
            <ErrorState inline title={t('bulk.limit.loadFailed')} error={limits.error} onRetry={limits.retry} />
          ) : limits.data ? (
            <LimitBars limits={limits.data} />
          ) : (
            <div aria-busy className="flex flex-col gap-inline">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-2 w-full" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-2 w-full" />
            </div>
          )}
          {limits.refreshing ? <p className="text-caption text-text-muted">{t('bulk.limit.refreshing')}</p> : null}
          {limits.refreshError ? <ErrorState inline title={t('bulk.limit.refreshFailed')} error={limits.refreshError} onRetry={() => void limits.refresh()} /> : null}
        </section>

        <section className="flex flex-col gap-control border-t border-border-default pt-block">
          <div className="flex items-baseline justify-between gap-inline">
            <h2 className="text-label font-semibold text-text-muted">{t('bulk.summary.willSend')}</h2>
            <span className={cx('text-heading-1 font-semibold', !data && 'text-text-muted')} aria-live="polite">
              {data ? t('bulk.count.people', { n: count(data.willSend, lang) }) : t('bulk.summary.unknown')}
            </span>
          </div>
          <Button variant="primary" size="lg" disabled={blocker !== null || preparing} loading={preparing} onClick={() => void prepare()}>
            {!data ? t('bulk.submit.idle') : check.at ? scheduleLabel(check.at) : t('bulk.submit.now', { n: count(data.willSend, lang) })}
          </Button>
          {check.at && otherZone ? <p className="text-caption text-text-muted">{t('bulk.submit.localTime', { at: dateTime(check.at, lang) })}</p> : null}
          {preparing ? (
            <p className="text-caption text-text-muted">{t('bulk.submit.preparing')}</p>
          ) : blocker ? (
            <BlockerLine
              blocker={blocker}
              stepNo={stepNo}
              problemText={problemText}
              loading={preview.loading}
              refreshing={limits.refreshing}
              onRefresh={() => void refreshLimits()}
            />
          ) : null}
        </section>
      </aside>

      {data && confirming ? (
        <ConfirmSend
          open
          onClose={() => setConfirming(false)}
          form={form}
          preview={data}
          template={template}
          content={content.data}
          lists={lists}
          at={check.at}
          scheduleLabel={scheduleLabel}
          lock={lock}
          refreshing={limits.refreshing}
          onRefreshLimits={() => void refreshLimits()}
          onPlanRefused={onSettingsStale}
          onStarted={(send) => {
            toast({ message: check.at ? t('bulk.scheduledToast', { at: dateTime(check.at, lang, form.timezone) }) : t('bulk.started'), tone: 'success' });
            navigate(paths.history(send.id));
          }}
        />
      ) : null}
    </div>
  );
}

function Section({ step, n, title, children }: { step: Step; n: number; title: string; children: ReactNode }) {
  return (
    <section id={`bulk-${step}`} aria-labelledby={`bulk-${step}-title`} className="flex scroll-mt-block flex-col gap-control rounded-card border border-border-default bg-bg-default p-block">
      <h2 id={`bulk-${step}-title`} className="flex items-center gap-inline text-heading-2 font-semibold">
        <span aria-hidden className="flex size-6 items-center justify-center rounded-pill bg-bg-selected text-label text-accent-hover">
          {n}
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function EmptyLine({ text, to, action }: { text: string; to: string; action: string }) {
  return (
    <div className="flex items-center gap-control rounded-control border border-dashed border-border-default px-control py-inline text-body-sm">
      <span className="flex-1 text-text-muted">{text}</span>
      <Link to={to} className={buttonClasses('secondary', 'sm')}>
        {action}
      </Link>
    </div>
  );
}

function ListPicker({ label, lists, value, onChange }: { label: string; lists: ListSummary[]; value: string[]; onChange: (ids: string[]) => void }) {
  const { t, lang } = useT();
  return (
    <fieldset className="flex flex-col gap-tight">
      <legend className="pb-tight text-label font-medium">{label}</legend>
      <div className="flex max-h-[200px] flex-col gap-tight overflow-y-auto">
        {lists.map((l) => (
          <label key={l.id} className="flex min-w-0 items-center gap-inline rounded-control px-tight py-hair text-body-sm hover:bg-bg-subtle">
            <input
              type="checkbox"
              checked={value.includes(l.id)}
              onChange={(e) => onChange(e.target.checked ? [...value, l.id] : value.filter((x) => x !== l.id))}
              className="size-4 shrink-0 accent-accent-default"
            />
            <span className="min-w-0 flex-1 truncate" title={l.name}>
              {l.name}
            </span>
            <span className="shrink-0 text-caption text-text-muted">{t('bulk.lists.count', { n: count(l.memberCount, lang) })}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Counts({
  state,
  preview,
  error,
  onRetry,
}: {
  state: 'waiting' | 'loading' | 'ready' | 'error';
  preview: SendPreview | null;
  error: unknown;
  onRetry: () => void;
}) {
  const { t, lang } = useT();
  if (state === 'waiting') return <p className="text-body-sm text-text-muted">{t('bulk.preview.waiting')}</p>;
  if (state === 'error') return <ErrorState inline title={t('bulk.preview.failed')} error={error} onRetry={onRetry} />;
  if (state === 'loading' || !preview) {
    return (
      <div aria-busy className="flex items-center gap-inline">
        <Skeleton className="h-5 w-24" />
        <span className="text-caption text-text-muted">{t('bulk.preview.checking')}</span>
      </div>
    );
  }
  const rows: [Key, number][] = [
    ['bulk.count.total', preview.total],
    ['bulk.count.suppressed', preview.skipped.suppressed],
    ['bulk.count.prior', preview.skipped.prior],
    ['bulk.count.duplicate', preview.skipped.duplicate],
    ['bulk.count.invalid', preview.skipped.invalid],
    ['bulk.count.overCap', preview.skipped.overCap],
  ];
  return (
    <dl className="flex flex-wrap items-baseline gap-x-block gap-y-tight rounded-control bg-bg-subtle px-control py-inline text-body-sm">
      {rows.map(([k, n], i) =>
        i === 0 || n > 0 ? (
          <div key={k} className="flex items-baseline gap-tight">
            <dt className="text-text-muted">{i === 0 ? t(k) : `− ${t(k)}`}</dt>
            <dd>{count(n, lang)}</dd>
          </div>
        ) : null,
      )}
      <div className="ml-auto flex items-baseline gap-tight">
        <dt className="text-text-muted">= {t('bulk.count.willSend')}</dt>
        <dd className="font-semibold">{t('bulk.count.people', { n: count(preview.willSend, lang) })}</dd>
      </div>
    </dl>
  );
}

function BlockerLine({
  blocker,
  stepNo,
  problemText,
  loading,
  refreshing,
  onRefresh,
}: {
  blocker: Blocker;
  stepNo: (s: Step) => number;
  problemText: (p: FormProblem) => string;
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { t } = useT();
  if (blocker.kind === 'plan') return <PlanBlocked />;
  if (blocker.kind === 'limits_unknown') return <LimitsUnknown onRefresh={onRefresh} refreshing={refreshing} />;
  if (blocker.kind === 'form') {
    // The section's number badge and title, as on the section itself.
    return (
      <a href={`#bulk-${blocker.step}`} className="flex items-center gap-tight text-caption text-text-muted hover:text-text-primary hover:underline">
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-pill bg-bg-selected text-[11px] text-accent-hover">
          {stepNo(blocker.step)}
        </span>
        {t('bulk.problem.at', { step: t(`bulk.step.${blocker.step}`), problem: problemText(blocker.problem) })}
      </a>
    );
  }
  if (blocker.kind === 'cap_unset') {
    return (
      <p className="text-caption text-text-muted">
        {t('bulk.problem.cap_unset')} ·{' '}
        <Link to={paths.settings('sending')} className="text-accent-default hover:underline">
          {t('settings.link.sending')}
        </Link>
      </p>
    );
  }
  if (blocker.kind === 'preview') return <p className="text-caption text-text-muted">{loading ? t('bulk.preview.checking') : t('bulk.problem.preview')}</p>;
  return <p className="text-caption text-text-muted">{t('bulk.problem.nothing')}</p>;
}

export function Rates({ limits }: { limits: Limits | undefined }) {
  const { t, lang } = useT();
  if (!limits) return null;
  const { bounce, complaint, sample, tracked } = limits.rates;
  // Cloudflare reports no bounces or complaints: "not tracked", never a reassuring 0%.
  if (tracked === false) return <p className="text-body-sm text-text-muted">{t('bulk.rates.untracked')}</p>;
  const pct = (r: number) => count(r * 100, lang, 2);
  const enough = sample >= 50;
  return (
    <div className="flex flex-col gap-hair text-body-sm">
      {enough ? (
        <p>
          {t('bulk.rates', { bounce: pct(bounce), complaint: pct(complaint) })}
          <span className="text-text-muted"> · {t('bulk.rates.sample', { n: count(sample, lang) })}</span>
        </p>
      ) : (
        <p className="text-text-muted">{t('bulk.rates.few', { n: count(sample, lang) })}</p>
      )}
      <p className="text-caption text-text-muted">{t('bulk.rates.target')}</p>
    </div>
  );
}
