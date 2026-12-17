import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, ArrowUp, Check, ChevronRight, MessageSquarePlus, Pencil, Sparkles, Square, Wrench, X } from 'lucide-react';
import { ApiError, type AiTarget, type ChatMailPreview, type ChatScope } from '@email-blast/api';
import { Badge, Button, Checkbox, Spinner, Textarea, type Tone } from '../../components/ui';
import { alertPhrase, alertView } from '../../lib/alerts';
import { errorKey } from '../../lib/errors';
import { useT, type T } from '../../lib/i18n';
import { paths } from '../../lib/routes';
import { usd } from '../../lib/format';
import { DraftPreview, type DraftMail } from '../notifications/DraftPreview';
import { CHAT_SCOPES, CLI_SCOPES, canDecide, type ChatItem, type ChatProblem, type ChatState } from './chatState';
import { useChat } from './useChat';

type ToolItem = Extract<ChatItem, { type: 'tool' }>;

/** The chat: scope picker, the conversation with tool rows and approval cards, and the message box. */
export function Chat({ target, viaLabel }: { target: AiTarget; viaLabel: string }) {
  const { t, lang } = useT();
  const chat = useChat(target);
  const { state } = chat;
  const [text, setText] = useState('');
  const started = state.items.length > 0 || state.sessionId !== null;

  const submit = () => {
    if (!text.trim() || state.busy) return;
    chat.ask(text);
    setText('');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-block gap-y-inline border-b border-border-default pb-control">
        <span className="flex items-center gap-tight text-label">
          <span className="text-text-muted">{t('ai.chat.via')}</span>
          <Badge tone="accent">{viaLabel}</Badge>
        </span>
        <ScopePicker state={state} cli={target.via === 'cli'} started={started} onChange={(scopes) => chat.dispatch({ type: 'scopes', scopes })} />
        <span className="flex-1" />
        {state.costUsd > 0 ? <span className="text-caption text-text-muted">{t('ai.chat.cost', { cost: usd(state.costUsd, lang) })}</span> : null}
        <Button size="sm" icon={MessageSquarePlus} onClick={chat.reset} disabled={!started}>
          {t('ai.chat.new')}
        </Button>
      </div>
      {state.scopes.includes('send') ? (
        <p role="note" className="mt-inline flex items-center gap-tight rounded-control bg-bg-warning px-control py-tight text-body-sm text-text-primary">
          <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0 text-status-warning" aria-hidden />
          {t('ai.chat.sendWarning')}
        </p>
      ) : null}

      <Log state={state} onDecide={chat.decide} onExample={(q) => chat.ask(q)} onRetry={chat.retry} />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex flex-col gap-tight border-t border-border-default pt-control"
      >
        <div className="flex items-end gap-inline">
          <Textarea
            aria-label={t('ai.chat.input')}
            rows={3}
            value={text}
            maxLength={20_000}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t('ai.chat.placeholder')}
            className="min-w-0 flex-1 resize-none"
          />
          {state.busy ? (
            <Button type="button" icon={Square} onClick={chat.stop}>
              {t('ai.chat.stop')}
            </Button>
          ) : (
            <Button type="submit" variant="primary" icon={ArrowUp} disabled={!text.trim()}>
              {t('ai.chat.ask')}
            </Button>
          )}
        </div>
        <p className="text-caption text-text-muted">{state.busy ? t('ai.chat.busyReason') : t('ai.chat.enterHint')}</p>
      </form>
    </div>
  );
}

function ScopePicker({ state, cli, started, onChange }: { state: ChatState; cli: boolean; started: boolean; onChange: (s: ChatScope[]) => void }) {
  const { t } = useT();
  const toggle = (scope: ChatScope, on: boolean) => onChange(CHAT_SCOPES.filter((s) => (s === scope ? on : state.scopes.includes(s))));
  return (
    <fieldset className="flex flex-wrap items-center gap-x-control gap-y-tight" title={started ? t('ai.chat.scope.locked') : undefined}>
      <legend className="float-left mr-tight text-label text-text-muted">{t('ai.chat.scopes')}</legend>
      {CHAT_SCOPES.map((scope) => {
        const cliBlocked = cli && !CLI_SCOPES.includes(scope);
        const reason = scope === 'read' ? t('ai.chat.scope.readFixed') : cliBlocked ? t('ai.chat.scope.cliOnly') : started ? t('ai.chat.scope.locked') : undefined;
        return (
          <span key={scope} title={reason}>
            <Checkbox
              label={t(`ai.chat.scope.${scope}`)}
              checked={scope === 'read' || (!cliBlocked && state.scopes.includes(scope))}
              disabled={scope === 'read' || cliBlocked || started}
              onChange={(on) => toggle(scope, on)}
            />
          </span>
        );
      })}
    </fieldset>
  );
}

function Log({
  state,
  onDecide,
  onExample,
  onRetry,
}: {
  state: ChatState;
  onDecide: ReturnType<typeof useChat>['decide'];
  onExample: (q: string) => void;
  onRetry: () => void;
}) {
  const { t } = useT();
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const last = state.items.at(-1);

  // Follow the answer while the person is at the bottom; leave them where they are when they scrolled up.
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [state.items, state.busy, state.problem]);

  if (state.items.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-control py-section text-center">
        <Sparkles size={28} strokeWidth={1.5} className="text-icon-default" aria-hidden />
        <h2 className="text-heading-2 font-semibold">{t('ai.chat.start')}</h2>
        <p className="max-w-[420px] text-body-sm text-text-muted">{t('ai.chat.startHint')}</p>
        <div className="flex flex-wrap justify-center gap-inline pt-tight">
          {(['ai.chat.example.1', 'ai.chat.example.2', 'ai.chat.example.3'] as const).map((k) => (
            <Button key={k} size="sm" onClick={() => onExample(t(k))}>
              {t(k)}
            </Button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
      role="log"
      aria-label={t('ai.chat.log')}
      aria-busy={state.busy}
      className="min-h-0 flex-1 overflow-y-auto py-block"
    >
      <div className="mx-auto flex max-w-[820px] flex-col gap-control">
        {state.items.map((item) =>
          item.type === 'user' ? (
            <div key={item.id} className="flex justify-end">
              <p className="max-w-[80%] rounded-card bg-bg-selected px-control py-inline text-body break-words whitespace-pre-wrap">
                <span className="sr-only">{t('ai.chat.you')}: </span>
                {item.text}
              </p>
            </div>
          ) : item.type === 'assistant' ? (
            <p key={item.id} className="text-body break-words whitespace-pre-wrap">
              <span className="sr-only">{t('ai.chat.assistant')}: </span>
              {item.text.trimStart()}
            </p>
          ) : (
            <ToolRow key={item.id} item={item} state={state} onDecide={onDecide} />
          ),
        )}
        {state.busy && last?.type !== 'assistant' ? (
          <p className="flex items-center gap-inline text-body-sm text-text-muted">
            <Spinner size={14} />
            {t('ai.chat.answering')}
          </p>
        ) : null}
        {state.stopped ? <p className="text-caption text-text-muted">{t('ai.chat.stopped')}</p> : null}
        {state.problem ? <ChatError problem={state.problem} onRetry={onRetry} /> : null}
      </div>
    </div>
  );
}

const TOOL_TONE = { running: 'neutral', ok: 'success', failed: 'error', waiting: 'warning' } as const satisfies Record<string, Tone>;

function toolStatus(item: ToolItem): keyof typeof TOOL_TONE {
  if (item.result) return item.result.ok ? 'ok' : 'failed';
  return item.approval?.state === 'waiting' ? 'waiting' : 'running';
}

const json = (v: unknown) => (v === undefined ? '—' : JSON.stringify(v, null, 2));

function ToolRow({ item, state, onDecide }: { item: ToolItem; state: ChatState; onDecide: ReturnType<typeof useChat>['decide'] }) {
  const { t } = useT();
  const status = toolStatus(item);
  return (
    <div className="flex flex-col gap-inline">
      <details className="group rounded-control border border-border-default text-body-sm">
        <summary className="flex cursor-pointer list-none items-center gap-inline px-control py-tight select-none hover:bg-bg-subtle">
          <ChevronRight size={14} strokeWidth={1.75} className="shrink-0 text-icon-default transition-transform group-open:rotate-90" aria-hidden />
          <Wrench size={14} strokeWidth={1.75} className="shrink-0 text-icon-default" aria-hidden />
          <code className="min-w-0 flex-1 truncate font-mono text-caption">{item.name}</code>
          {status === 'running' && state.busy ? <Spinner size={12} /> : null}
          <Badge tone={TOOL_TONE[status]}>{t(`ai.chat.tool.${status}`)}</Badge>
        </summary>
        <div className="grid gap-inline border-t border-border-default px-control py-inline">
          <span className="text-caption text-text-muted">{t('ai.chat.tool.input')}</span>
          <pre className="max-h-48 overflow-auto rounded-control bg-bg-subtle p-inline font-mono text-caption break-all whitespace-pre-wrap">{json(item.input)}</pre>
          {item.result ? (
            <>
              <span className="text-caption text-text-muted">{t('ai.chat.tool.output')}</span>
              <pre className="max-h-48 overflow-auto rounded-control bg-bg-subtle p-inline font-mono text-caption break-all whitespace-pre-wrap">
                {json(item.result.output)}
              </pre>
            </>
          ) : null}
        </div>
      </details>
      {item.approval ? <ApprovalCard item={item} state={state} onDecide={onDecide} /> : null}
    </div>
  );
}

const STATE_TONE = { approved: 'success', rejected: 'neutral', skipped: 'neutral', expired: 'warning' } as const satisfies Record<string, Tone>;

/** A chat mail card as DraftPreview shows it (every recipient, name, files, HTML, original). */
export function chatMail(m: ChatMailPreview): DraftMail {
  return {
    from: m.from ?? '—',
    fromName: m.fromName ?? null,
    to: m.to,
    cc: m.cc,
    bcc: m.bcc ?? [],
    subject: m.subject,
    text: m.text,
    html: m.html ?? null,
    attachments: m.attachments ?? [],
    forwardOf: m.forwardOf ?? null,
    original: m.original ?? null,
  };
}

const ids = (v: unknown) => (Array.isArray(v) ? v.length : 0);

/** One line for a change waiting for approval ('목록 · 추가 3명'); null for a tool this build does not know. */
export function changeSummary(name: string, input: unknown, t: T): string | null {
  const i = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  switch (name) {
    case 'mark_read':
      return t(i.read === false ? 'ai.chat.change.mark_unread' : 'ai.chat.change.mark_read', { n: ids(i.ids) });
    case 'archive_messages':
      return t('ai.chat.change.archive_messages', { n: ids(i.ids) });
    case 'add_list_members':
      return t('ai.chat.change.add_list_members', { n: ids(i.members) });
  }
  return null;
}

/** What a tool's failure says, when it says something readable. */
function resultMessage(output: unknown): string | null {
  if (typeof output !== 'object' || output === null) return null;
  const o = output as { message?: unknown; error?: unknown; status?: unknown };
  return typeof o.message === 'string' ? o.message : typeof o.error === 'string' ? o.error : typeof o.status === 'string' ? o.status : null;
}

function ApprovalCard({ item, state, onDecide }: { item: ToolItem; state: ChatState; onDecide: ReturnType<typeof useChat>['decide'] }) {
  const { t } = useT();
  const a = item.approval!;
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(a.mail?.text ?? '');
  const can = canDecide(state, item.id);
  const reason = can ? undefined : state.busy ? t('ai.chat.approval.busy') : undefined;
  const sends = a.kind !== 'write';

  return (
    <article aria-label={t(`ai.chat.approval.${a.kind}`)} className="ml-block flex flex-col gap-control rounded-card border border-accent-default/40 bg-bg-default p-block">
      <header className="flex items-center gap-inline">
        <h3 className="text-body-strong font-semibold">{t(`ai.chat.approval.${a.kind}`)}</h3>
        {a.state !== 'waiting' ? <Badge tone={STATE_TONE[a.state]}>{t(`ai.chat.approval.state.${a.state}`)}</Badge> : null}
        {a.state === 'approved' && item.result ? (
          <Badge tone={item.result.ok ? 'success' : 'error'}>{t(item.result.ok ? 'ai.chat.approval.done' : 'ai.chat.approval.failed')}</Badge>
        ) : null}
      </header>
      {a.mail ? (
        <DraftPreview
          mail={chatMail(a.mail)}
          body={
            editing ? (
              <div className="flex flex-col gap-tight">
                {a.mail.html ? <p className="text-body-sm text-status-warning">{t('notifications.approval.htmlNote')}</p> : null}
                <Textarea aria-label={t('notifications.approval.body')} rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
              </div>
            ) : undefined
          }
        />
      ) : (
        <ChangeRequest name={item.name} input={item.input} />
      )}
      {item.result && !item.result.ok && resultMessage(item.result.output) ? (
        <p className="text-body-sm break-words text-status-error">{resultMessage(item.result.output)}</p>
      ) : null}

      {a.state === 'waiting' ? (
        <div className="flex flex-wrap items-center gap-inline" title={reason}>
          <Button
            variant="primary"
            icon={Check}
            disabled={!can || (editing && !body.trim())}
            onClick={() => onDecide({ callId: item.id, approve: true, ...(editing && body !== a.mail?.text ? { text: body } : {}) })}
          >
            {sends ? t('ai.chat.approval.approveSend') : t('ai.chat.approval.approve')}
          </Button>
          {a.mail ? (
            <Button
              icon={editing ? X : Pencil}
              disabled={!can}
              onClick={() => {
                if (editing) setBody(a.mail?.text ?? '');
                setEditing(!editing);
              }}
            >
              {editing ? t('ai.chat.approval.editCancel') : t('ai.chat.approval.edit')}
            </Button>
          ) : null}
          <span className="flex-1" />
          <Button variant="ghost" icon={X} disabled={!can} onClick={() => onDecide({ callId: item.id, approve: false })}>
            {t('ai.chat.approval.reject')}
          </Button>
        </div>
      ) : (a.state === 'skipped' || a.state === 'expired') && a.approvalId ? (
        <Link to={`${paths.notifications()}?tab=approvals`} className="self-start text-label font-medium text-accent-default hover:underline">
          {t('ai.chat.approval.inApprovals')}
        </Link>
      ) : null}
    </article>
  );
}

/** A change waiting for approval: one summary line, the request itself folded under 'Show raw'. */
function ChangeRequest({ name, input }: { name: string; input: unknown }) {
  const { t } = useT();
  const summary = changeSummary(name, input, t);
  return (
    <div className="flex flex-col gap-tight">
      <span className="text-caption text-text-muted">{t('ai.chat.approval.request')}</span>
      {summary ? <p className="text-body-sm font-medium">{summary}</p> : null}
      <details className="group text-body-sm" open={!summary}>
        <summary className="flex cursor-pointer list-none items-center gap-tight text-label text-text-muted select-none hover:text-text-primary">
          <ChevronRight size={14} strokeWidth={1.75} className="transition-transform group-open:rotate-90" aria-hidden />
          {t('ai.chat.approval.raw')}
        </summary>
        <pre className="mt-tight max-h-48 overflow-auto rounded-control bg-bg-subtle p-inline font-mono text-caption break-all whitespace-pre-wrap">{json(input)}</pre>
      </details>
    </div>
  );
}

/** The ai_* / cli_* phrase and its fix when the problem is a status code; otherwise the cause. */
function ChatError({ problem, onRetry }: { problem: ChatProblem; onRetry: () => void }) {
  const { t, tAny, lang } = useT();
  const view = useMemo(() => {
    if (problem.source === 'stream') {
      const phrase = alertPhrase(problem.problem, lang);
      if (phrase) return { text: phrase, alert: alertView(problem.problem), retry: false };
      return { text: problem.problem === 'tool_limit' ? t('ai.chat.error.tool_limit') : t('ai.chat.error.internal'), alert: null, retry: false };
    }
    const e = problem.error;
    if (e instanceof ApiError && e.status === 409) return { text: t('ai.chat.error.busy'), alert: null, retry: true };
    const phrase = e instanceof ApiError && e.alert ? alertPhrase(e.alert, lang) : null;
    if (phrase && e instanceof ApiError && e.alert) return { text: phrase, alert: alertView(e.alert), retry: true };
    return { text: `${t('ai.chat.error.request')} · ${t(errorKey(e))}`, alert: null, retry: true };
  }, [problem, lang, t]);

  return (
    <div role="alert" className="flex flex-wrap items-center gap-inline rounded-control border border-status-error/40 bg-bg-default px-control py-inline text-body-sm">
      <AlertTriangle size={16} strokeWidth={1.75} className="shrink-0 text-status-error" aria-hidden />
      <span className="min-w-0 flex-1 break-words">{view.text}</span>
      {view.alert?.to && view.alert.actionKey ? (
        <Link to={view.alert.to} className="shrink-0 text-label font-medium text-accent-default hover:underline">
          {tAny(view.alert.actionKey, 'alert.unknown.action')}
        </Link>
      ) : null}
      {view.retry ? (
        <Button size="sm" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      ) : null}
    </div>
  );
}
