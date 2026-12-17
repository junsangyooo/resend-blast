import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ExternalLink } from 'lucide-react';
import { ApiError, type CatchAllView, type RoutingRule, type RuleDecision } from '@email-blast/api';
import { Badge, Button, Checkbox, ErrorState, RadioCards, Skeleton } from '../../components/ui';
import { host, openExternal } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT, type Key } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { StatusLine } from '../settings/parts';
import { canCopy, catchAllCopyable, changedDecisions, defaultDecisions, keepPicks, tokenListUrl } from './wizard';

type Action = RuleDecision['action'];

const CHOICES: { action: Action; label: Key }[] = [
  { action: 'keep', label: 'setup.rules.keep' },
  { action: 'move', label: 'setup.rules.move' },
  { action: 'move_copy', label: 'setup.rules.moveCopy' },
];

/** What keep and move mean depends on where the rule sends mail today: an inbox, another Worker, or nowhere (drop). */
const FACT_BY_TARGET: Record<RoutingRule['action'], { keep: Key; move: Key }> = {
  forward: { keep: 'setup.rules.keepFact', move: 'setup.rules.moveFact' },
  worker: { keep: 'setup.rules.keepWorkerFact', move: 'setup.rules.moveWorkerFact' },
  drop: { keep: 'setup.rules.keepDropFact', move: 'setup.rules.moveDropFact' },
};

/** The line under one choice for this rule. */
export function choiceFact(rule: Pick<RoutingRule, 'action'>, action: Action): Key {
  if (action === 'keep') return FACT_BY_TARGET[rule.action].keep;
  if (action === 'move') return FACT_BY_TARGET[rule.action].move;
  return 'setup.rules.moveCopyFact';
}

function Target({ rule }: { rule: Pick<RoutingRule, 'action' | 'destinations'> }) {
  const { t } = useT();
  if (rule.action === 'forward') return <span className="min-w-0 break-all">{rule.destinations.join(', ')}</span>;
  if (rule.action === 'worker') return <span className="min-w-0 break-all text-text-muted">{t('setup.rules.otherWorker', { name: rule.destinations.join(', ') })}</span>;
  return <span className="text-text-muted">{t('setup.rules.drop')}</span>;
}

/** The replaced catch-all matters only when it sent mail somewhere (a forward, or another Worker). */
const catchAllMatters = (c: CatchAllView | null): c is CatchAllView => !!c && !c.ours && c.enabled && (c.action === 'worker' || canCopy(c));

/** "Email Routing Addresses" is missing: copies to verified addresses need it (the token check let it pass). */
const needsAddresses = (e: unknown) => e instanceof ApiError && e.alert === 'cf_permission';

/**
 * Before the catch-all is replaced (setup step 3, the domain add dialog): what it does today, and whether its
 * forward addresses keep getting a copy (`copy`, on by default). Renders nothing when there is nothing to lose.
 * A failed read does not block: the run then keeps the copy (the host's default).
 */
export function CatchAllChoice({ zoneId, copy, onCopy, disabled = false }: { zoneId: string; copy: boolean; onCopy: (on: boolean) => void; disabled?: boolean }) {
  const { t } = useT();
  const rules = useQuery(() => host.routingRules(zoneId), [zoneId]);
  const c = rules.data?.previousCatchAll ?? null;
  if (rules.error && !rules.data) {
    return (
      <StatusLine
        tone="warning"
        action={
          <Button size="sm" onClick={rules.retry}>
            {t('common.retry')}
          </Button>
        }
      >
        {t('setup.catchAll.loadFailed')}
      </StatusLine>
    );
  }
  if (!rules.data) return <Skeleton className="h-16 w-full" />;
  if (!catchAllMatters(c)) return null;
  return (
    <div className="flex flex-col gap-inline rounded-card border border-status-warning/40 bg-bg-warning p-block">
      <span className="flex flex-wrap items-center gap-inline text-body-sm">
        <span className="font-medium">{t('setup.catchAll.current')}</span>
        <ArrowRight size={14} className="text-icon-default" aria-hidden />
        <Target rule={c} />
      </span>
      <span className="text-caption text-text-muted">{c.action === 'worker' ? t('setup.catchAll.replaceWorker') : t('setup.catchAll.replace')}</span>
      {c.action === 'forward' ? (
        <Checkbox checked={copy} disabled={disabled} onChange={onCopy} label={t('setup.rules.catchAllCopy', { to: c.destinations.join(', ') })} description={t('setup.rules.catchAllFact')} />
      ) : null}
    </div>
  );
}

export interface RulesApplyHandle {
  /** Applies the changed decisions; true when nothing is left to do. */
  apply: () => Promise<boolean>;
  busy: boolean;
}

/**
 * Existing Email Routing rules of a zone, one decision each (named rules keep by default; the replaced catch-all
 * keeps getting a copy when it was forwarding). `onReady` hands the parent the apply call, so the wizard's "다음"
 * button applies them; `onLoadFailed` tells it why there is nothing to apply. move_copy needs verified
 * destinations: Cloudflare mails each new one a link and nothing changes until they are confirmed.
 */
export function RulesDecisions({ zoneId, domain, onReady, onLoadFailed }: { zoneId: string; domain: string; onReady: (h: RulesApplyHandle | null) => void; onLoadFailed?: (failed: boolean) => void }) {
  const { t } = useT();
  const rules = useQuery(() => host.routingRules(zoneId), [zoneId]);
  const loadFailed = !rules.data && !!rules.error;
  const failedRef = useRef(onLoadFailed);
  failedRef.current = onLoadFailed;
  useEffect(() => failedRef.current?.(loadFailed), [loadFailed]);
  const [decisions, setDecisions] = useState<Record<string, Action>>({});
  const [busy, setBusy] = useState(false);
  const [unverified, setUnverified] = useState<string[]>([]);
  const [failure, setFailure] = useState<unknown>(null);
  const [applied, setApplied] = useState(false);

  const data = rules.data;
  // What is stored now (the catch-all copy is sent only when it differs); picks survive a reload.
  const initial = data ? defaultDecisions(data) : {};
  useEffect(() => {
    if (data) setDecisions((prev) => keepPicks(prev, data));
  }, [data]);

  useEffect(() => {
    if (!data) {
      onReady(null);
      return;
    }
    const apply = async () => {
      const changed = changedDecisions(decisions, initial);
      if (!changed.length) return true;
      setBusy(true);
      setFailure(null);
      setUnverified([]);
      try {
        const r = await host.applyRules(zoneId, changed);
        if (!r.applied) {
          setUnverified(r.unverified);
          return false;
        }
        setApplied(true);
        rules.retry();
        return true;
      } catch (e) {
        setFailure(e);
        // Part may have gone through (a rule moved before a later one failed): show what is left.
        rules.retry();
        return false;
      } finally {
        setBusy(false);
      }
    };
    onReady({ apply, busy });
    // `rules.retry` is stable; the handle changes with the decisions.
  }, [data, decisions, busy, zoneId, onReady]);

  if (!data) {
    if (rules.error) return <ErrorState title={t('setup.rules.loadFailed')} error={rules.error} onRetry={rules.retry} />;
    return (
      <div className="flex flex-col gap-inline" aria-busy="true">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  const copyCatchAll = catchAllCopyable(data);
  const prevCatchAll = catchAllMatters(data.previousCatchAll) ? data.previousCatchAll : null;
  if (!data.rules.length && !prevCatchAll) {
    return <StatusLine tone="success">{applied ? t('setup.rules.applied') : t('setup.rules.none', { domain })}</StatusLine>;
  }

  return (
    <div className="flex flex-col gap-block">
      <ul className="flex flex-col gap-control">
        {data.rules.map((r) => (
          <li key={r.id} className="flex flex-col gap-control rounded-card border border-border-default p-block">
            <div className="flex flex-wrap items-center gap-inline text-body-sm">
              <span className="font-medium break-all">{r.address}</span>
              <ArrowRight size={14} className="text-icon-default" aria-hidden />
              <Target rule={r} />
              {!r.enabled ? <Badge>{t('setup.rules.disabled')}</Badge> : null}
            </div>
            <RadioCards
              size="sm"
              label={t('setup.rules.decisionFor', { address: r.address })}
              value={decisions[r.id] ?? null}
              onChange={(action) => setDecisions({ ...decisions, [r.id]: action })}
              disabled={busy}
              items={CHOICES.map((c) => {
                const off = c.action === 'move_copy' && !canCopy(r);
                return { value: c.action, title: t(c.label), description: off ? t('setup.rules.copyUnavailable') : t(choiceFact(r, c.action)), disabled: off };
              })}
            />
          </li>
        ))}
        {prevCatchAll ? (
          <li className="flex flex-col gap-inline rounded-card border border-border-default p-block">
            <span className="text-body-sm font-medium">{t('setup.rules.catchAll')}</span>
            <span className="flex flex-wrap items-center gap-inline text-caption text-text-muted">
              {t('setup.rules.catchAllBefore')}
              <Target rule={prevCatchAll} />
            </span>
            {copyCatchAll ? (
              <Checkbox
                checked={decisions.catch_all === 'move_copy'}
                disabled={busy}
                onChange={(on) => setDecisions({ ...decisions, catch_all: on ? 'move_copy' : 'keep' })}
                label={t('setup.rules.catchAllCopy', { to: prevCatchAll.destinations.join(', ') })}
                description={t('setup.rules.catchAllFact')}
              />
            ) : null}
          </li>
        ) : null}
      </ul>
      <p className="text-caption text-text-muted">{t('setup.rules.changeLater')}</p>
      {unverified.length ? <StatusLine tone="warning">{t('setup.rules.unverified', { list: unverified.join(', '), n: unverified.length })}</StatusLine> : null}
      {failure && needsAddresses(failure) ? (
        <StatusLine
          tone="error"
          action={
            <Button size="sm" icon={ExternalLink} onClick={() => openExternal(tokenListUrl(null))}>
              {t('setup.run.editToken')}
            </Button>
          }
        >
          {t('setup.rules.needAddresses')}
        </StatusLine>
      ) : failure ? (
        <StatusLine tone="error">
          {t('setup.rules.applyFailed')} · {t(errorKey(failure))}
        </StatusLine>
      ) : null}
      {applied ? <StatusLine tone="success">{t('setup.rules.applied')}</StatusLine> : null}
    </div>
  );
}

