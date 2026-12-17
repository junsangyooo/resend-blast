import { useCallback, useEffect, useReducer, useRef } from 'react';
import { ApiError, type AiTarget, type ChatDecision, type ChatEvent, type ChatInput, type ChatTurn } from '@email-blast/api';
import { host } from '../../lib/api';
import { chatReducer, initialChat, toTurns, type ChatItem, type ChatState } from './chatState';

/** What one POST /host/chat carries, kept so a failed call can be tried again as it was. */
export interface ChatRequest {
  sessionId: string | null;
  messages: ChatTurn[];
  decisions?: ChatDecision[];
  /** The conversation including this request's user turn: sent whole when the session has expired. */
  conversation: ChatItem[];
}

export type ChatStream = (input: ChatInput, signal: AbortSignal) => AsyncIterable<ChatEvent>;

const isExpired = (e: unknown) => e instanceof ApiError && e.status === 404;

/**
 * Runs one request against the stream and reports every line. A 404 on a live session means it expired:
 * a user turn is sent again as a new session with the whole conversation; decisions cannot be (their session
 * is gone), so their cards turn expired. Returns how the request ended.
 */
export async function runChat(
  req: ChatRequest,
  base: AiTarget & Pick<ChatInput, 'scopes'>,
  stream: ChatStream,
  signal: AbortSignal,
  dispatch: (a: Parameters<typeof chatReducer>[1]) => void,
): Promise<'done' | 'stopped' | 'failed' | 'expired'> {
  const input: ChatInput = {
    via: base.via,
    ...(base.cli ? { cli: base.cli } : {}),
    sessionId: req.sessionId,
    messages: req.messages,
    ...(req.decisions?.length ? { decisions: req.decisions } : {}),
    ...(req.sessionId ? {} : { scopes: base.scopes }),
  };
  let ended = false;
  try {
    for await (const event of stream(input, signal)) {
      if (event.type === 'done' || event.type === 'error') ended = true;
      dispatch({ type: 'event', event });
    }
    if (!ended) throw new ApiError('network', 'The answer stopped before it finished', null);
    return 'done';
  } catch (e) {
    if (signal.aborted) {
      dispatch({ type: 'stopped' });
      return 'stopped';
    }
    if (req.sessionId && isExpired(e)) {
      dispatch({ type: 'expired' });
      if (req.decisions?.length) return 'expired';
      return runChat({ ...req, sessionId: null, messages: toTurns(req.conversation), decisions: undefined }, base, stream, signal, dispatch);
    }
    dispatch({ type: 'failed', error: e });
    return 'failed';
  }
}

/** The chat on this screen: ask, decide approval cards, stop, try again, start over. */
export function useChat(target: AiTarget | null) {
  const [state, dispatch] = useReducer(chatReducer, undefined, () => initialChat());
  const latest = useRef<ChatState>(state);
  latest.current = state;
  const controller = useRef<AbortController | null>(null);
  const last = useRef<ChatRequest | null>(null);
  const seq = useRef(0);

  useEffect(() => () => controller.current?.abort(), []);

  const run = useCallback(
    async (req: ChatRequest) => {
      if (!target) return;
      const c = new AbortController();
      controller.current = c;
      last.current = req;
      await runChat(req, { ...target, scopes: latest.current.scopes }, (input, signal) => host.chat(input, signal), c.signal, dispatch);
      if (controller.current === c) controller.current = null;
    },
    [target],
  );

  const ask = useCallback(
    (text: string) => {
      const s = latest.current;
      const t = text.trim();
      if (!t || s.busy || !target) return;
      const id = `u${++seq.current}`;
      const conversation: ChatItem[] = [...s.items, { type: 'user', id, text: t }];
      dispatch({ type: 'ask', id, text: t });
      void run({ sessionId: s.sessionId, messages: s.sessionId ? [{ role: 'user', text: t }] : toTurns(conversation), conversation });
    },
    [run, target],
  );

  const decide = useCallback(
    (decision: ChatDecision) => {
      const s = latest.current;
      if (s.busy || !s.sessionId) return;
      dispatch({ type: 'decide', decisions: [decision] });
      void run({ sessionId: s.sessionId, messages: [], decisions: [decision], conversation: s.items });
    },
    [run],
  );

  /** The failed request again, as it was. */
  const retry = useCallback(() => {
    const req = last.current;
    if (!req || latest.current.busy) return;
    dispatch(req.decisions?.length ? { type: 'decide', decisions: req.decisions } : { type: 'retry' });
    void run(req);
  }, [run]);

  const stop = useCallback(() => controller.current?.abort(), []);
  const reset = useCallback(() => {
    controller.current?.abort();
    last.current = null;
    dispatch({ type: 'reset' });
  }, []);

  return { state, dispatch, ask, decide, retry, stop, reset };
}
