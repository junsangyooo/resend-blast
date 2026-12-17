import { useEffect, useState } from 'react';
import { ApiError, type AiDraftApproval, type AiUsageReport, type CliId, type MessageDetail, type Settings } from '@email-blast/api';
import { api, host } from '../../lib/api';
import { count } from '../../lib/format';
import type { Lang, T } from '../../lib/i18n';
import { useQuery, type Query } from '../../lib/query';
import { authFailed } from './headers';
import { useMailMeta } from './mailbox';

/**
 * How this screen can make AI reply drafts.
 * - worker: the Worker holds the API key; drafts are stored (hasAiDraft) and made with makeAiDraft.
 * - host: a local CLI through the host (the person's own subscription); drafts live on this screen only.
 *   `cli` is set when no AI is connected but the host found a signed-in CLI; otherwise the host uses the
 *   CLI chosen in Settings › AI.
 * - none: nothing connected (the panel shows the way to Settings › AI).
 */
export type AiAccess = { kind: 'worker' } | { kind: 'host'; cli?: CliId } | { kind: 'none' };

/**
 * Asked once per screen, and only once `wanted` turns true (the first message opened, the studio chosen):
 * settings (shared), then the Worker connection or the host's CLI list (which starts the CLI binaries to
 * read their versions, so it is not asked on every screen).
 */
export function useAiAccess(wanted = true): Query<AiAccess> {
  const { settings } = useMailMeta();
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    if (wanted) setAsked(true);
  }, [wanted]);
  const known = settings.data !== undefined;
  const provider = settings.data?.ai.provider ?? null;
  const q = useQuery<AiAccess>(
    known && asked
      ? async () => {
          if (provider) {
            const c = await api.connections();
            return c.ai.connected ? { kind: 'worker' } : { kind: 'host' };
          }
          const clis = await host.cliStatus();
          const ready = clis.find((c) => c.installed && c.problem === null);
          return ready ? { kind: 'host', cli: ready.id } : { kind: 'none' };
        }
      : null,
    [known, provider, asked],
  );
  // Settings failed: the same failure, with its retry.
  if (!known && settings.error) return { ...q, error: settings.error, retry: settings.retry };
  return q;
}

/** Mail that never gets a draft on its own (F41): failed authentication, bulk mail, addresses turned off. */
export function autoDraftExcluded(m: MessageDetail, s: Settings): boolean {
  const only = s.ai.replyDrafts.addresses.map((a) => a.toLowerCase());
  return authFailed(m.auth) || m.bulk || (only.length > 0 && !only.includes(m.ourAddress.toLowerCase()));
}

/**
 * A reply draft the Worker held back (429): the daily draft count or the AI budget. Only these may be made anyway
 * ("그래도 생성", force); a provider's own rate limit (alert ai_rate_limited) is not.
 */
export function draftLimit(e: unknown): 'daily' | 'budget' | null {
  if (!(e instanceof ApiError) || e.code !== 'rate_limited') return null;
  if (e.alert === 'ai_budget_exhausted') return 'budget';
  return e.alert ? null : 'daily';
}

/** "model · 1,234 tokens · $0.0021" (a CLI subscription has no price). */
export function usageText(u: AiUsageReport, t: T, lang: Lang): string {
  const tokens = count(u.inputTokens + u.outputTokens, lang);
  const cost = u.costUsd === null ? t('mail.ai.subscription') : `$${u.costUsd.toFixed(4)}`;
  return t('mail.ai.usage', { model: u.model, tokens, cost });
}

/**
 * What the panel says about the draft's reply approval (AI-M6). `done`: a reply went out or is going out (approved
 * and sent through the approval, or the person replied by hand, which closed the approval), so the draft is not
 * offered again. A rejection without a reply keeps the buttons: remaking and replying by hand is the next step.
 */
export type ApprovalNote = { kind: 'open' | 'rejected' | 'sending' | 'sent' | 'replied'; via: NonNullable<AiDraftApproval['decidedVia']>; done: boolean };

export function approvalNote(a: AiDraftApproval | null | undefined, replied: boolean): ApprovalNote | null {
  if (!a) return null;
  const via = a.decidedVia ?? 'app';
  switch (a.status) {
    case 'approved':
      return { kind: 'sending', via, done: true };
    case 'sent':
      return { kind: 'sent', via, done: true };
    case 'rejected':
      return replied ? { kind: 'replied', via, done: true } : { kind: 'rejected', via, done: false };
    default:
      return { kind: 'open', via, done: false };
  }
}
