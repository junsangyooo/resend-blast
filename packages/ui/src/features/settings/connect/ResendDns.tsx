import { useEffect, useRef, useState } from 'react';
import { Circle, CircleAlert, CircleCheck, CircleMinus, ExternalLink, RefreshCw, TriangleAlert, Wand2 } from 'lucide-react';
import { ApiError, type DomainEntry, type ResendDnsEvent, type ResendDnsPlan, type ResendDnsRecord, type ResendDomainState, type ResendRecordReason } from '@email-blast/api';
import { StepGuide, type GuideStep } from '../../../components/StepGuide';
import { Badge, Button, Dialog, Spinner, cx, type Tone } from '../../../components/ui';
import { api, host, openExternal } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT, type Key } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { dnsRecordsUrl, tokenListUrl } from '../../setup/wizard';
import { CodeValue, CopyButton, StatusLine } from '../parts';

/** Resend's domain list, and its page on regions (resend.com/docs/dashboard/domains/regions). */
const RESEND_DOMAINS = 'https://resend.com/domains';
const RESEND_REGIONS = 'https://resend.com/docs/dashboard/domains/regions';
/** The region a domain is registered in: Resend's default (the host registers with it). */
const DEFAULT_REGION = 'us-east-1';

/** A record's row while the dialog is open: its state in the plan, then what writing it did. */
export type RowState = ResendDnsRecord['state'] | 'running' | 'added' | 'failed';
export type RecordProblem = 'permission' | 'refused' | 'audit' | 'error';

export interface RunRow {
  record: ResendDnsRecord;
  state: RowState;
  problem?: RecordProblem;
}

/**
 * The dialog's steps: `register` (the domain is not in Resend: what will happen, one button registers it) →
 * `confirm` (the records against the zone; '레코드 n개 추가' is the only write to DNS) → `applying` → `done`.
 */
export interface DnsRun {
  phase: 'loading' | 'register' | 'registering' | 'confirm' | 'applying' | 'done' | 'error';
  plan: ResendDnsPlan | null;
  rows: RunRow[];
  verifyRequested: boolean;
  verifyProblem: 'audit' | 'error' | null;
  /** The plan changed between the confirm and the apply: nothing was written, the fresh list is shown. */
  changed: boolean;
  error: unknown;
  /** What failed: reading, registering, writing, or the recheck. */
  errorAt: 'load' | 'register' | 'apply' | 'recheck' | null;
}

export const initialRun: DnsRun = { phase: 'loading', plan: null, rows: [], verifyRequested: false, verifyProblem: null, changed: false, error: null, errorAt: null };

export const rowsOf = (plan: ResendDnsPlan): RunRow[] => plan.records.map((record) => ({ record, state: record.state }));

/** The step a plan read now belongs to: registration first, then the records. */
export const runFor = (plan: ResendDnsPlan, extra: Partial<DnsRun> = {}): DnsRun => ({ ...initialRun, phase: plan.inResend ? 'confirm' : 'register', plan, rows: rowsOf(plan), ...extra });

/** One event of the apply stream into the dialog's state. The first record still to add shows as running. */
export function applyDnsEvent(run: DnsRun, e: ResendDnsEvent): DnsRun {
  const mark = (rows: RunRow[]): RunRow[] => {
    const next = rows.findIndex((r) => r.state === 'add' || r.state === 'running');
    return rows.map((r, i) => (i === next && r.state === 'add' ? { ...r, state: 'running' } : r));
  };
  switch (e.type) {
    case 'plan':
      return { ...run, phase: 'applying', plan: e.plan, rows: mark(rowsOf(e.plan)) };
    case 'plan_changed':
      // Nothing written: the list as it is now, for a new confirm.
      return runFor(e.plan, { changed: true });
    case 'record': {
      const rows = run.rows.map((r, i) => (i === e.index ? { ...r, state: e.result as RowState, ...(e.problem ? { problem: e.problem } : {}) } : r));
      return { ...run, rows: mark(rows) };
    }
    case 'done':
      // The plan read again: what is in DNS now. Rows keep what this run did (added, failed).
      return {
        ...run,
        phase: 'done',
        plan: e.plan,
        verifyRequested: e.verifyRequested,
        verifyProblem: e.verifyProblem ?? null,
        rows: run.rows.map((r, i) => (r.state === 'added' || r.state === 'failed' ? r : { record: e.plan.records[i] ?? r.record, state: e.plan.records[i]?.state ?? r.state })),
      };
    case 'error':
      return { ...run, phase: 'error', error: new Error(e.message), errorAt: 'apply' };
  }
}

/** Every sending record is in DNS (optional ones never count): the verification can be asked. */
export const sendingReady = (plan: ResendDnsPlan | null) => !!plan?.inResend && plan.records.every((r) => !r.required || r.state === 'present');

const ROW: Record<RowState, { key: Key; icon: typeof Circle | null; cls: string }> = {
  add: { key: 'settings.resend.dns.state.add', icon: Circle, cls: 'text-text-muted' },
  running: { key: 'settings.resend.dns.state.running', icon: null, cls: 'text-accent-default' },
  added: { key: 'settings.resend.dns.state.added', icon: CircleCheck, cls: 'text-status-success' },
  present: { key: 'settings.resend.dns.state.present', icon: CircleCheck, cls: 'text-status-success' },
  conflict: { key: 'settings.resend.dns.state.conflict', icon: TriangleAlert, cls: 'text-status-warning' },
  skipped: { key: 'settings.resend.dns.state.skipped', icon: CircleMinus, cls: 'text-text-muted' },
  failed: { key: 'settings.resend.dns.state.failed', icon: CircleAlert, cls: 'text-status-error' },
};

const PROBLEM: Record<RecordProblem, Key> = {
  permission: 'settings.resend.dns.problem.permission',
  refused: 'settings.resend.dns.problem.refused',
  audit: 'settings.resend.dns.problem.audit',
  error: 'settings.resend.dns.problem.error',
};

const SKIPPED: Record<Exclude<ResendRecordReason, 'spf_multiple'>, Key> = {
  optional: 'settings.resend.dns.skipped.optional',
  outside: 'settings.resend.dns.skipped.outside',
  type: 'settings.resend.dns.skipped.type',
  apex_mx: 'settings.resend.dns.skipped.apexMx',
  quotes: 'settings.resend.dns.skipped.quotes',
};

/** Resend's domain status (resend.com/docs/dashboard/domains/introduction). */
const STATUS: Record<string, { key: Key; tone: Tone }> = {
  not_started: { key: 'settings.resend.dns.status.notStarted', tone: 'neutral' },
  pending: { key: 'settings.resend.dns.status.pending', tone: 'warning' },
  verified: { key: 'settings.resend.dns.status.verified', tone: 'success' },
  partially_verified: { key: 'settings.resend.dns.status.partial', tone: 'warning' },
  partially_failed: { key: 'settings.resend.dns.status.partialFailed', tone: 'error' },
  failed: { key: 'settings.resend.dns.status.failed', tone: 'error' },
  temporary_failure: { key: 'settings.resend.dns.status.temporary', tone: 'warning' },
};

/** Resend's regions and where each is (resend.com/docs/dashboard/domains/regions). */
const CITY: Record<string, Key> = {
  'us-east-1': 'settings.resend.dns.city.usEast1',
  'eu-west-1': 'settings.resend.dns.city.euWest1',
  'sa-east-1': 'settings.resend.dns.city.saEast1',
  'ap-northeast-1': 'settings.resend.dns.city.apNortheast1',
};

const ERROR_AT: Record<NonNullable<DnsRun['errorAt']>, Key> = {
  load: 'settings.resend.dns.loadFailed',
  register: 'settings.resend.dns.registerFailed',
  apply: 'settings.resend.dns.applyFailed',
  recheck: 'settings.resend.dns.recheckFailed',
};

const DOMAIN_STATE: Record<ResendDomainState, { key: Key; tone: Tone }> = {
  verified: { key: 'settings.resend.verified', tone: 'success' },
  unverified: { key: 'settings.resend.unverified', tone: 'warning' },
  none: { key: 'settings.resend.missing', tone: 'warning' },
};

/**
 * Resend's refusal that is not about the key: of the domain itself (another account has it, the plan is full), or any
 * other (with Resend's own words). Each has its own line; only the key's own errors say the key is wrong.
 */
const refusalOf = (e: unknown) => (e instanceof ApiError && e.detail?.resend ? { kind: e.detail.resend, message: e.detail.resendMessage ?? null } : null);

/**
 * The connected domains and their Resend state; one not verified yet gets "자동 등록": the domain registered with
 * Resend, its sending records written into Cloudflare (never changing one), and verification asked, without
 * leaving the app.
 */
export function ResendDomains({ onChanged }: { onChanged?: () => void }) {
  const { t } = useT();
  const entries = useQuery(() => api.domains(), []);
  const [open, setOpen] = useState<DomainEntry | null>(null);
  const list = (entries.data ?? []).filter((e) => e.zoneId && e.status === 'active');

  if (entries.error && !entries.data) {
    return (
      <StatusLine
        tone="error"
        action={
          <Button size="sm" onClick={entries.retry}>
            {t('common.retry')}
          </Button>
        }
      >
        {t('settings.resend.domainsFailed')} · {t(errorKey(entries.error))}
      </StatusLine>
    );
  }
  if (!entries.data) return <Spinner />;
  if (!list.length) return <StatusLine tone="warning">{t('settings.resend.noDomains')}</StatusLine>;
  return (
    <>
      <ul className="flex flex-col rounded-card border border-border-default">
        {list.map((d) => {
          const st = DOMAIN_STATE[d.resendStatus];
          return (
            <li key={d.domain} className="flex min-h-11 flex-wrap items-center gap-control border-b border-border-default px-block py-inline last:border-b-0">
              <span className="min-w-0 flex-1 truncate text-body-sm font-medium">{d.domain}</span>
              <Badge tone={st.tone}>{t(st.key)}</Badge>
              {d.resendStatus !== 'verified' ? (
                <Button size="sm" icon={Wand2} onClick={() => setOpen(d)}>
                  {t('settings.resend.dns.auto')}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {open?.zoneId ? (
        <ResendDnsDialog
          zoneId={open.zoneId}
          domain={open.domain}
          onClose={() => {
            setOpen(null);
            entries.retry();
            onChanged?.();
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Opening reads only. Step 1 (the domain not in Resend yet): what will happen, and one button that registers it.
 * Step 2: the records Resend lists, each against the zone; '레코드 n개 추가' writes the missing sending records
 * one by one (the confirmed list or nothing: a list changed since is shown again), then the domain's state with
 * a recheck. A conflict is never written: its steps show what to change by hand, with the value to paste.
 */
export function ResendDnsDialog({ zoneId, domain, onClose }: { zoneId: string; domain: string; onClose: () => void }) {
  const { t } = useT();
  const [run, setRun] = useState<DnsRun>(initialRun);
  const [checking, setChecking] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const load = async () => {
    setRun(initialRun);
    try {
      setRun(runFor(await host.resendDns(zoneId)));
    } catch (e) {
      setRun({ ...initialRun, phase: 'error', error: e, errorAt: 'load' });
    }
  };

  const register = async () => {
    setRun((r) => ({ ...r, phase: 'registering', error: null, errorAt: null }));
    try {
      setRun(runFor(await host.prepareResendDns(zoneId)));
    } catch (e) {
      setRun((r) => ({ ...r, phase: 'register', error: e, errorAt: 'register' }));
    }
  };

  const apply = async () => {
    if (!run.plan) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    let state: DnsRun = { ...run, phase: 'applying', changed: false, verifyProblem: null, error: null, errorAt: null, rows: run.rows.map((r) => (r.state === 'failed' ? { record: r.record, state: 'add' } : r)) };
    setRun(state);
    try {
      for await (const e of host.applyResendDns(zoneId, run.plan.fingerprint, ctrl.signal)) {
        state = applyDnsEvent(state, e);
        setRun(state);
      }
      if (state.phase === 'applying') setRun({ ...state, phase: 'error', error: new Error('stream ended'), errorAt: 'apply' });
    } catch (e) {
      if (!ctrl.signal.aborted) setRun({ ...state, phase: 'error', error: e, errorAt: 'apply' });
    }
  };

  /**
   * Resend's verdict and the zone read again (nothing written). The dialog goes back to the confirm, so whatever is
   * still to do is offered: records missing again, or the verification once a conflict was fixed by hand.
   */
  const recheck = async () => {
    setChecking(true);
    try {
      setRun(runFor(await host.resendDns(zoneId)));
    } catch (e) {
      setRun((r) => ({ ...r, error: e, errorAt: 'recheck' }));
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    void load();
    return () => abort.current?.abort();
  }, [zoneId]);

  const counts = (s: RowState) => run.rows.filter((r) => r.state === s).length;
  const toAdd = counts('add');
  const conflictRows = run.rows.filter((r) => r.state === 'conflict');
  const failed = counts('failed');
  const permission = run.rows.some((r) => r.state === 'failed' && r.problem === 'permission');
  const status = run.plan?.inResend && run.plan.status ? (STATUS[run.plan.status] ?? { key: 'settings.resend.dns.status.unknown' as Key, tone: 'neutral' as Tone }) : null;
  const region = (code: string) => (CITY[code] ? `${code} (${t(CITY[code])})` : code);
  const refusal = run.errorAt ? refusalOf(run.error) : null;
  const domainRefusal = run.errorAt === 'register' && refusal && refusal.kind !== 'refused' ? refusal.kind : null;

  const footer =
    run.phase === 'register' || run.phase === 'registering' ? (
      <>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" loading={run.phase === 'registering'} onClick={() => void register()}>
          {t('settings.resend.dns.register')}
        </Button>
      </>
    ) : run.phase === 'confirm' ? (
      <>
        <Button onClick={onClose}>{t(toAdd > 0 ? 'common.cancel' : 'common.close')}</Button>
        {toAdd > 0 ? (
          <Button variant="primary" onClick={() => void apply()}>
            {t('settings.resend.dns.add', { n: toAdd })}
          </Button>
        ) : sendingReady(run.plan) && run.plan?.status !== 'verified' ? (
          <Button variant="primary" onClick={() => void apply()}>
            {t('settings.resend.dns.verify')}
          </Button>
        ) : (
          <Button variant="primary" icon={RefreshCw} loading={checking} onClick={() => void recheck()}>
            {t('settings.resend.dns.recheck')}
          </Button>
        )}
      </>
    ) : run.phase === 'done' ? (
      <>
        {failed > 0 ? <Button onClick={() => void apply()}>{t('common.retry')}</Button> : null}
        <Button icon={RefreshCw} loading={checking} onClick={() => void recheck()}>
          {t('settings.resend.dns.recheck')}
        </Button>
        <Button variant="primary" onClick={onClose}>
          {t('common.close')}
        </Button>
      </>
    ) : run.phase === 'error' ? (
      <>
        <Button onClick={onClose}>{t('common.close')}</Button>
        <Button variant="primary" onClick={() => void (run.errorAt === 'load' ? load() : recheck())}>
          {t(run.errorAt === 'load' ? 'common.retry' : 'settings.resend.dns.recheck')}
        </Button>
      </>
    ) : null;

  return (
    <Dialog open onClose={onClose} dismissible={run.phase !== 'applying' && run.phase !== 'registering'} size="lg" title={t('settings.resend.dns.title', { domain })} footer={footer}>
      <div className="flex flex-col gap-block">
        {run.phase === 'loading' ? (
          <span className="flex items-center gap-inline text-body-sm text-text-muted">
            <Spinner /> {t('settings.resend.dns.loading')}
          </span>
        ) : null}

        {run.phase === 'register' || run.phase === 'registering' ? (
          <StepGuide
            label={t('settings.resend.dns.steps')}
            steps={[
              { text: t('settings.resend.dns.step1', { region: region(DEFAULT_REGION) }), fact: t('settings.resend.dns.step1Fact'), link: { label: t('settings.resend.dns.regions'), url: RESEND_REGIONS } },
              { text: t('settings.resend.dns.step2'), fact: t('settings.resend.dns.step2Fact') },
              { text: t('settings.resend.dns.step3') },
            ]}
          />
        ) : null}

        {run.plan?.inResend && run.phase !== 'loading' ? (
          <div className="flex flex-wrap items-center gap-x-control gap-y-tight text-body-sm">
            {status ? (
              <span className="flex items-center gap-inline">
                <span className="text-text-muted">{t('settings.resend.dns.status')}</span>
                <Badge tone={status.tone}>{t(status.key)}</Badge>
              </span>
            ) : null}
            {run.plan.region ? <span className="text-caption text-text-muted">{t('settings.resend.dns.region', { region: region(run.plan.region) })}</span> : null}
          </div>
        ) : null}

        {run.changed ? <StatusLine tone="warning">{t('settings.resend.dns.planChanged')}</StatusLine> : null}

        {run.phase === 'confirm' ? (
          <p className="text-body-sm text-text-muted">{toAdd > 0 ? t('settings.resend.dns.intro') : conflictRows.length ? t('settings.resend.dns.nothingToAdd') : t('settings.resend.dns.allThere')}</p>
        ) : null}

        {run.plan?.inResend && run.rows.length ? (
          <ol className="flex flex-col rounded-card border border-border-default" aria-busy={run.phase === 'applying'}>
            {run.rows.map((r, i) => (
              <RecordRow key={i} row={r} />
            ))}
          </ol>
        ) : null}

        {permission && run.phase === 'done' ? (
          <div className="flex flex-col gap-inline">
            <StatusLine tone="error">{t('settings.resend.dns.permissionNote')}</StatusLine>
            <StepGuide
              label={t('settings.resend.dns.permission')}
              steps={[
                { text: t('settings.resend.dns.perm1'), link: { label: t('settings.resend.dns.editToken'), url: tokenListUrl(null) } },
                { text: t('settings.resend.dns.perm2') },
                { text: t('settings.resend.dns.perm3') },
                { text: t('settings.resend.dns.perm4') },
              ]}
            />
          </div>
        ) : null}

        {/* After the token: nothing else can be written until it can edit DNS. */}
        {run.phase !== 'applying' && run.phase !== 'loading' ? conflictRows.map((r, i) => <ConflictSteps key={i} record={r.record} domain={domain} />) : null}

        {run.phase === 'done' && failed > 0 && !permission ? <StatusLine tone="error">{t('settings.resend.dns.failedNote', { n: failed })}</StatusLine> : null}
        {run.phase === 'done' && run.verifyRequested ? <StatusLine tone="success">{t('settings.resend.dns.verifyRequested')}</StatusLine> : null}
        {run.phase === 'done' && run.verifyProblem ? <StatusLine tone="error">{t(run.verifyProblem === 'audit' ? 'settings.resend.dns.verifyAudit' : 'settings.resend.dns.verifyError')}</StatusLine> : null}
        {domainRefusal ? (
          <StatusLine
            tone="error"
            action={
              <Button size="sm" icon={ExternalLink} onClick={() => openExternal(RESEND_DOMAINS)}>
                {t('settings.resend.dns.openResend')}
              </Button>
            }
          >
            {t(domainRefusal === 'domain_taken' ? 'settings.resend.dns.domainTaken' : 'settings.resend.dns.domainLimit')}
          </StatusLine>
        ) : refusal && run.errorAt ? (
          <div className="flex flex-col gap-tight">
            <StatusLine tone="error">{run.errorAt === 'register' ? t('settings.resend.dns.refused') : `${t(ERROR_AT[run.errorAt])} · ${t('settings.resend.dns.refusedBy')}`}</StatusLine>
            {refusal.message ? <p className="text-caption text-text-muted">{t('settings.resend.dns.resendSays', { message: refusal.message })}</p> : null}
          </div>
        ) : run.error && run.errorAt ? (
          <StatusLine tone="error">
            {t(ERROR_AT[run.errorAt])} · {t(errorKey(run.error))}
          </StatusLine>
        ) : null}
      </div>
    </Dialog>
  );
}

/** One conflict, fixed by hand in Cloudflare: where, which record, what to put there, then a recheck. */
function ConflictSteps({ record: r, domain }: { record: ResendDnsRecord; domain: string }) {
  const { t } = useT();
  const multiple = r.reason === 'spf_multiple';
  const step3: GuideStep = multiple
    ? { text: t('settings.resend.dns.fix3Multiple'), fact: t('settings.resend.dns.mergeByHand'), copy: r.value }
    : r.merged
      ? { text: t('settings.resend.dns.fix3Merged'), copy: r.merged }
      : r.merged === null
        ? { text: t('settings.resend.dns.fix3ByHand'), copy: r.value }
        : { text: t('settings.resend.dns.fix3Replace'), copy: r.value };
  return (
    <StepGuide
      label={t('settings.resend.dns.fix', { type: r.type, name: r.name })}
      steps={[
        { text: t('settings.resend.dns.fix1'), link: { label: t('settings.resend.dns.openDns'), url: dnsRecordsUrl(null, domain) } },
        { text: multiple ? t('settings.resend.dns.fix2Multiple', { name: r.name, n: r.existing.length }) : t('settings.resend.dns.fix2', { type: r.type, name: r.name }) },
        step3,
        { text: t('settings.resend.dns.fix4') },
      ]}
    />
  );
}

function RecordRow({ row }: { row: RunRow }) {
  const { t } = useT();
  const { record: r, state } = row;
  const look = ROW[state];
  const Icon = look.icon;
  // A record still to add, or one that failed: its value with a copy button, so it can be added by hand.
  const copyable = state === 'add' || state === 'running' || state === 'failed';
  return (
    <li className="flex items-start gap-control border-b border-border-default px-block py-inline last:border-b-0">
      <span className={cx('flex size-5 shrink-0 items-center justify-center pt-hair', look.cls)}>{Icon ? <Icon size={18} strokeWidth={1.75} aria-hidden /> : <Spinner />}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-tight">
        <span className="flex flex-wrap items-center gap-inline">
          <Badge>{r.type}</Badge>
          <span className="min-w-0 font-code text-caption break-all">{r.name}</span>
          {r.priority !== null ? <span className="text-caption text-text-muted">{t('settings.resend.dns.priority', { n: r.priority })}</span> : null}
        </span>
        {state === 'conflict' ? (
          <>
            {/* Left as it is: shown plain (the app never changes it). */}
            {r.existing.map((v) => (
              <span key={v} className="flex min-w-0 flex-col gap-hair">
                <span className="text-caption text-text-muted">{t('settings.resend.dns.current')}</span>
                <span className="font-code text-caption break-all">{v}</span>
              </span>
            ))}
            {/* SPF: the existing record with Resend's mechanisms added (one SPF per name); otherwise Resend's value. */}
            <span className="text-caption text-text-muted">{t(r.merged ? 'settings.resend.dns.merged' : 'settings.resend.dns.needed')}</span>
            <span className="flex min-w-0 items-start gap-inline">
              <CodeValue className="min-w-0 flex-1">{r.merged ?? r.value}</CodeValue>
              <CopyButton text={r.merged ?? r.value} />
            </span>
            {r.reason === 'spf_multiple' ? (
              <span className="text-caption text-status-warning">{t('settings.resend.dns.spfMultiple', { n: r.existing.length })}</span>
            ) : r.merged === null ? (
              <span className="text-caption text-status-warning">{t('settings.resend.dns.mergeByHand')}</span>
            ) : null}
          </>
        ) : copyable ? (
          <span className="flex min-w-0 items-start gap-inline">
            <CodeValue className="min-w-0 flex-1">{r.value}</CodeValue>
            <CopyButton text={r.value} />
          </span>
        ) : (
          <span className="font-code text-caption break-all text-text-muted">{r.value}</span>
        )}
        {state === 'skipped' && r.reason && r.reason !== 'spf_multiple' ? <span className="text-caption text-text-muted">{t(SKIPPED[r.reason])}</span> : null}
        {state === 'failed' ? <span className="text-caption text-status-error">{t(PROBLEM[row.problem ?? 'error'])}</span> : null}
      </div>
      <span className={cx('shrink-0 pt-hair text-caption', state === 'failed' ? 'text-status-error' : state === 'conflict' ? 'text-status-warning' : 'text-text-muted')}>{t(look.key)}</span>
    </li>
  );
}
