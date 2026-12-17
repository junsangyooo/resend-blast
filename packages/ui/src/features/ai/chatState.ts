import { CHAT_DEFAULT_SCOPES, type ChatDecision, type ChatEvent, type ChatMailPreview, type ChatScope, type ChatTurn } from '@email-blast/api';

/** The host takes at most this many turns when a conversation is sent again. */
export const MAX_TURNS = 200;
/** Scopes a chat can ask for; 'read' is always on. */
export const CHAT_SCOPES: readonly ChatScope[] = ['read', 'draft', 'lists', 'send'];
/** A local CLI chat offers read and draft tools only. */
export const CLI_SCOPES: readonly ChatScope[] = ['read', 'draft'];

/**
 * An approval card's state. waiting: the host waits for a decision. approved / rejected: decided here.
 * skipped: the person wrote on without deciding (the host reports it as not done; drafts stay in Approvals).
 * expired: the chat session ended before a decision.
 */
export type ApprovalState = 'waiting' | 'approved' | 'rejected' | 'skipped' | 'expired';

export interface ChatApproval {
  kind: 'draft' | 'write' | 'send';
  mail: ChatMailPreview | null;
  /** Draft tools: the approval the mail waits in (also in Notifications › Approvals). */
  approvalId: string | null;
  state: ApprovalState;
}

export type ChatItem =
  | { type: 'user'; id: string; text: string }
  | { type: 'assistant'; id: string; text: string }
  | { type: 'tool'; id: string; name: string; input: unknown; result: { ok: boolean; output: unknown } | null; approval: ChatApproval | null };

/** stream: an `error` line (problem = AlertCode | 'tool_limit' | 'internal'). request: the call itself failed. */
export type ChatProblem = { source: 'stream'; problem: string; message?: string } | { source: 'request'; error: unknown };

export interface ChatState {
  sessionId: string | null;
  /** Fixed once the session starts. */
  scopes: ChatScope[];
  items: ChatItem[];
  /** A request is open (answering or applying decisions). */
  busy: boolean;
  /** Approval call ids the host waits for. */
  pending: string[];
  problem: ChatProblem | null;
  costUsd: number;
  /** The person stopped the last answer; it may be cut short. */
  stopped: boolean;
}

export type ChatAction =
  | { type: 'ask'; id: string; text: string }
  | { type: 'decide'; decisions: ChatDecision[] }
  | { type: 'retry' }
  | { type: 'event'; event: ChatEvent }
  | { type: 'failed'; error: unknown }
  | { type: 'expired' }
  | { type: 'stopped' }
  | { type: 'scopes'; scopes: ChatScope[] }
  | { type: 'reset' };

export function initialChat(scopes: readonly ChatScope[] = CHAT_DEFAULT_SCOPES): ChatState {
  return { sessionId: null, scopes: [...scopes], items: [], busy: false, pending: [], problem: null, costUsd: 0, stopped: false };
}

const mapTools = (items: ChatItem[], fn: (t: Extract<ChatItem, { type: 'tool' }>) => ChatItem): ChatItem[] =>
  items.map((i) => (i.type === 'tool' ? fn(i) : i));

const setApproval = (items: ChatItem[], test: (t: Extract<ChatItem, { type: 'tool' }>, a: ChatApproval) => boolean, state: ApprovalState): ChatItem[] =>
  mapTools(items, (t) => (t.approval && test(t, t.approval) ? { ...t, approval: { ...t.approval, state } } : t));

function onEvent(s: ChatState, e: ChatEvent): ChatState {
  switch (e.type) {
    case 'session':
      return { ...s, sessionId: e.sessionId };
    case 'text': {
      const last = s.items.at(-1);
      if (last?.type === 'assistant') return { ...s, items: [...s.items.slice(0, -1), { ...last, text: last.text + e.delta }] };
      return { ...s, items: [...s.items, { type: 'assistant', id: `a${s.items.length}`, text: e.delta }] };
    }
    case 'tool_call':
      if (s.items.some((i) => i.type === 'tool' && i.id === e.id)) return s;
      return { ...s, items: [...s.items, { type: 'tool', id: e.id, name: e.name, input: e.input, result: null, approval: null }] };
    case 'tool_result': {
      const result = { ok: e.ok, output: e.output };
      if (!s.items.some((i) => i.type === 'tool' && i.id === e.id)) {
        return { ...s, items: [...s.items, { type: 'tool', id: e.id, name: e.name, input: undefined, result, approval: null }] };
      }
      return {
        ...s,
        items: mapTools(s.items, (t) =>
          t.id !== e.id ? t : { ...t, result, approval: t.approval?.state === 'waiting' ? { ...t.approval, state: 'skipped' } : t.approval },
        ),
      };
    }
    case 'approval': {
      const approval: ChatApproval = { kind: e.kind, mail: e.mail, approvalId: e.approvalId, state: 'waiting' };
      if (!s.items.some((i) => i.type === 'tool' && i.id === e.callId)) {
        return { ...s, items: [...s.items, { type: 'tool', id: e.callId, name: e.name, input: e.input, result: null, approval }] };
      }
      return { ...s, items: mapTools(s.items, (t) => (t.id === e.callId ? { ...t, approval } : t)) };
    }
    case 'done':
      return { ...s, busy: false, pending: e.pending, costUsd: s.costUsd + (e.usage?.costUsd ?? 0) };
    case 'error':
      return { ...s, busy: false, problem: { source: 'stream', problem: e.problem, message: e.message } };
  }
}

export function chatReducer(s: ChatState, a: ChatAction): ChatState {
  switch (a.type) {
    case 'ask':
      return { ...s, busy: true, problem: null, stopped: false, items: [...s.items, { type: 'user', id: a.id, text: a.text }] };
    case 'decide': {
      const by = new Map(a.decisions.map((d) => [d.callId, d.approve]));
      return {
        ...s,
        busy: true,
        problem: null,
        stopped: false,
        items: mapTools(s.items, (t) => (t.approval && by.has(t.id) ? { ...t, approval: { ...t.approval, state: by.get(t.id) ? 'approved' : 'rejected' } } : t)),
      };
    }
    case 'retry':
      return { ...s, busy: true, problem: null, stopped: false };
    case 'event':
      return onEvent(s, a.event);
    case 'failed':
      // Decisions that never reached the host still wait there: put their cards back.
      return {
        ...s,
        busy: false,
        problem: { source: 'request', error: a.error },
        items: setApproval(s.items, (t, ap) => ap.state !== 'waiting' && ap.state !== 'skipped' && t.result === null && s.pending.includes(t.id), 'waiting'),
      };
    case 'expired':
      return {
        ...s,
        sessionId: null,
        pending: [],
        items: setApproval(s.items, (t, ap) => t.result === null && (ap.state === 'waiting' || ap.state === 'approved' || ap.state === 'rejected'), 'expired'),
      };
    case 'stopped':
      return { ...s, busy: false, stopped: true };
    case 'scopes':
      return s.sessionId || s.items.length ? s : { ...s, scopes: a.scopes };
    case 'reset':
      return initialChat(s.scopes);
  }
}

/**
 * The conversation as the host takes it when a session has to start again (it expired): user turns, then each
 * model step as an assistant turn (its text and tool calls) followed by the tool results that came back.
 */
export function toTurns(items: ChatItem[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  let step: { text: string; calls: Extract<ChatItem, { type: 'tool' }>[] } | null = null;
  const flush = () => {
    if (!step) return;
    const calls = step.calls.filter((c) => c.input !== undefined);
    out.push({ role: 'assistant', text: step.text, ...(calls.length ? { toolCalls: calls.map((c) => ({ id: c.id, name: c.name, input: c.input })) } : {}) });
    for (const c of calls) if (c.result) out.push({ role: 'tool', toolCallId: c.id, name: c.name, output: c.result.output });
    step = null;
  };
  for (const item of items) {
    if (item.type === 'user') {
      flush();
      out.push({ role: 'user', text: item.text });
    } else if (item.type === 'assistant') {
      if (step?.calls.length) flush();
      step ??= { text: '', calls: [] };
      step.text += item.text;
    } else {
      step ??= { text: '', calls: [] };
      step.calls.push(item);
    }
  }
  flush();
  return out.slice(-MAX_TURNS);
}

/** Cards the person can decide now: waiting, known to the host, and no answer is running. */
export function canDecide(s: ChatState, callId: string): boolean {
  if (s.busy || !s.sessionId || !s.pending.includes(callId)) return false;
  const t = s.items.find((i) => i.type === 'tool' && i.id === callId);
  return t?.type === 'tool' && t.approval?.state === 'waiting';
}
