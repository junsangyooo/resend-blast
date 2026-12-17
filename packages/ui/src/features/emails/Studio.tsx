import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ArrowDown, ArrowUp, ImageUp, Images, Redo2, Sparkles, Trash2, Undo2 } from 'lucide-react';
import type { AiUsageReport } from '@email-blast/api';
import { renderTemplate, sanitizeInline, specWidthPx } from '@email-blast/core/blocks';
import type { Brand } from '@email-blast/core/brand';
import { Button, IconButton, Input, Skeleton, Spinner, cx, useToast } from '../../components/ui';
import { host } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT, type Key } from '../../lib/i18n';
import type { Query } from '../../lib/query';
import { paths } from '../../lib/routes';
import { ProblemLine } from '../compose';
import { frameDocument, hasRemoteImages } from '../mail/parse';
import { RemoteImagesNote } from '../mail/MailFrame';
import { usageText, type AiAccess } from '../mail/ai';
import { IMAGE_ACCEPT, imageProblem, isImageUrl, isLinkUrl, uploadImage } from './assets';
import { ImageLibrary, uploadErrorKey } from './ImageLibrary';
import { EmailPreview } from './EmailPreview';
import { aiTurns, applyAi, editField, fullSpec, moveBlock, removeBlock, type ChatTurn, type StudioDoc } from './studioDoc';

export type StudioChange = { kind: 'hand' | 'ai' | 'other'; unit: string };

interface Props {
  doc: StudioDoc;
  onChange: (next: StudioDoc, change: StudioChange) => void;
  brand: Brand;
  access: Query<AiAccess>;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Shown under the preview (the unsubscribe line a send adds when the email has none). */
  below?: ReactNode;
  /** Remote images load only after '이미지 보기' (a tracking pixel in an agent's draft would report the preview). */
  allowRemote: boolean;
  onShowRemote: () => void;
}

/** What was clicked in the preview: a block, and an image or link field inside it. */
interface Target {
  blockId: string;
  image?: { field: string; src: string };
  link?: { field: string; href: string };
}

const EXAMPLES: Key[] = ['emails.studio.example1', 'emails.studio.example2', 'emails.studio.example3'];

/** Editor-only styles inside the preview, from the app's tokens (the frame cannot read the app's CSS). */
function editorCss(): string {
  const css = getComputedStyle(document.documentElement);
  const accent = css.getPropertyValue('--color-accent-default').trim();
  const border = css.getPropertyValue('--color-border-default').trim();
  return `[data-eb-f]{outline:1px dashed transparent;outline-offset:2px;border-radius:2px}
[data-eb-f]:hover{outline-color:${border};cursor:text}
[data-eb-f]:focus{outline:2px solid ${accent}}
[data-eb-i],[data-eb-l]{cursor:pointer}
.eb-sel{outline:2px solid ${accent};outline-offset:-2px}
.eb-changed{box-shadow:inset 3px 0 0 ${accent}}`;
}

/** Text of an edited element as typed: <br> and block breaks become line breaks (CSS text-transform ignored). */
function plainTextOf(el: Element): string {
  let out = '';
  el.childNodes.forEach((n) => {
    if (n.nodeType === 3) out += n.nodeValue ?? '';
    else if (n.nodeName === 'BR') out += '\n';
    else if (n.nodeType === 1) {
      const block = /^(DIV|P)$/.test(n.nodeName);
      if (block && out && !out.endsWith('\n')) out += '\n';
      out += plainTextOf(n as Element);
    }
  });
  return out.replace(/\n$/, '');
}

export function Studio({ doc, onChange, brand, access, canUndo, canRedo, onUndo, onRedo, below, allowRemote, onShowRemote }: Props) {
  const { t } = useT();
  const toast = useToast();
  // The preview re-renders for structural changes only; typing stays in the frame (caret kept).
  const [view, setView] = useState({ doc, rev: 0 });
  const rendered = view.doc;
  const typedSpec = useRef(doc.spec);
  const [changed, setChanged] = useState<string[]>([]);
  const [target, setTarget] = useState<Target | null>(null);
  const latest = useRef(doc);
  latest.current = doc;
  const cb = useRef({ onChange, onUndo, onRedo });
  cb.current = { onChange, onUndo, onRedo };

  useEffect(() => {
    if (doc.spec === typedSpec.current) return;
    typedSpec.current = doc.spec;
    setView((v) => ({ doc, rev: v.rev + 1 }));
    setTarget(null);
  }, [doc.spec]); // subject and preheader do not show in the frame: they alone never re-render it

  const html = useMemo(() => renderTemplate(fullSpec(rendered), brand, { annotate: true }), [rendered, brand]);
  const frameDoc = useMemo(() => frameDocument({ html, text: null }, { allowRemote, extraCss: editorCss() }), [html, allowRemote]);

  const attach = (d: Document) => {
    for (const id of changed) d.querySelector(`[data-eb-b="${CSS.escape(id)}"]`)?.classList.add('eb-changed');
    d.querySelectorAll<HTMLElement>('[data-eb-f]').forEach((el) => {
      el.setAttribute('contenteditable', el.getAttribute('data-eb-k') === 'rich' ? 'true' : 'plaintext-only');
      el.setAttribute('spellcheck', 'false');
    });
    const editable = (n: EventTarget | null) => ((n as Element | null)?.closest?.('[data-eb-f]') as HTMLElement | null) ?? null;

    d.addEventListener('input', (e) => {
      const el = editable(e.target);
      const field = el?.getAttribute('data-eb-f');
      if (!el || !field) return;
      const rich = el.getAttribute('data-eb-k') === 'rich';
      const value = rich ? sanitizeInline(el.innerHTML, brand.email.colors) : plainTextOf(el);
      const next = editField(latest.current, field, value);
      typedSpec.current = next.spec;
      latest.current = next;
      cb.current.onChange(next, { kind: 'hand', unit: `b:${field.slice(0, field.indexOf(':'))}` });
    });
    d.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && (k === 'z' || k === 'y')) {
        e.preventDefault();
        if (k === 'y' || e.shiftKey) cb.current.onRedo();
        else cb.current.onUndo();
        return;
      }
      const el = editable(e.target);
      if (e.key === 'Enter' && el) {
        e.preventDefault();
        if (el.getAttribute('data-eb-k') === 'rich' || e.shiftKey) d.execCommand('insertLineBreak');
      }
      if (e.key === 'Escape' && el) el.blur();
    });
    // Paste as plain text: no outside markup enters the email.
    d.addEventListener('paste', (e) => {
      const el = editable(e.target);
      if (!el) return;
      e.preventDefault();
      const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n');
      d.execCommand('insertText', false, el.getAttribute('data-eb-k') === 'rich' ? text : text.replace(/\s*\n\s*/g, ' '));
    });
    d.addEventListener('click', (e) => {
      const el = e.target as Element;
      const block = el.closest?.('[data-eb-b]');
      d.querySelectorAll('.eb-sel').forEach((x) => x.classList.remove('eb-sel'));
      if (!block) {
        setTarget(null);
        return;
      }
      block.classList.add('eb-sel');
      const img = el.closest('[data-eb-i]');
      const link = el.closest('[data-eb-l]');
      setTarget({
        blockId: block.getAttribute('data-eb-b')!,
        image: img ? { field: img.getAttribute('data-eb-i')!, src: img.getAttribute('src') ?? '' } : undefined,
        link: link ? { field: link.getAttribute('data-eb-l')!, href: link.getAttribute('href') ?? '' } : undefined,
      });
    });
  };

  const structural = (next: StudioDoc, unit: string) => {
    setChanged([]);
    onChange(next, { kind: 'other', unit });
  };

  const bar = target ? (
    <TargetBar
      key={`${target.blockId}:${target.image?.field ?? ''}:${target.link?.field ?? ''}`}
      target={target}
      first={doc.spec.blocks[0]?.id === target.blockId}
      last={doc.spec.blocks[doc.spec.blocks.length - 1]?.id === target.blockId}
      onMove={(by) => structural(moveBlock(latest.current, target.blockId, by), `move:${target.blockId}`)}
      onRemove={() => {
        structural(removeBlock(latest.current, target.blockId), `remove:${target.blockId}`);
        setTarget(null);
      }}
      onField={(field, value) => structural(editField(latest.current, field, value), `field:${field}`)}
      onUploadFailed={(name, e) => toast({ tone: 'error', message: `${name} · ${t('emails.image.uploadFailed')} · ${t(errorKey(e))}` })}
    />
  ) : null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <Chat
        doc={doc}
        access={access}
        onAnswer={(base, answer) => {
          const { doc: next, changed: ids } = applyAi(base, answer, latest.current);
          setChanged(ids);
          onChange(next, { kind: 'ai', unit: 'ai' });
          return ids.length;
        }}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center gap-tight border-b border-border-default bg-bg-default px-block">
          <IconButton icon={Undo2} label={t('emails.studio.undo')} size="sm" onClick={onUndo} disabled={!canUndo} />
          <IconButton icon={Redo2} label={t('emails.studio.redo')} size="sm" onClick={onRedo} disabled={!canRedo} />
          <span className="ml-inline text-caption text-text-muted">{doc.spec.blocks.length ? t('emails.studio.editHint') : t('emails.studio.emptyHint')}</span>
        </div>
        {doc.spec.blocks.length ? (
          <EmailPreview
            doc={frameDoc}
            frameKey={view.rev}
            title={doc.subject}
            width={specWidthPx(rendered.spec)}
            links="inert"
            onDocument={attach}
            top={bar}
            above={!allowRemote && hasRemoteImages(html) ? <RemoteImagesNote onShow={onShowRemote} /> : null}
            below={below}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-inline bg-bg-sidebar p-section text-center">
            <Sparkles size={28} strokeWidth={1.25} className="text-icon-default" aria-hidden />
            <p className="text-body-strong font-medium">{t('emails.studio.blankTitle')}</p>
            <p className="max-w-[360px] text-body-sm text-text-muted">{t('emails.studio.blankHint')}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function TargetBar({
  target,
  first,
  last,
  onMove,
  onRemove,
  onField,
  onUploadFailed,
}: {
  target: Target;
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onField: (field: string, value: string) => void;
  onUploadFailed: (name: string, e: unknown) => void;
}) {
  const { t } = useT();
  const [src, setSrc] = useState(target.image?.src ?? '');
  const [href, setHref] = useState(target.link?.href ?? '');
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [library, setLibrary] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const applySrc = (e?: FormEvent) => {
    e?.preventDefault();
    if (!target.image) return;
    if (!isImageUrl(src)) return setProblem(t('emails.studio.imageUrlInvalid'));
    setProblem(null);
    onField(target.image.field, src.trim());
  };
  const applyHref = (e?: FormEvent) => {
    e?.preventDefault();
    if (!target.link) return;
    if (!isLinkUrl(href)) return setProblem(t('emails.studio.linkInvalid'));
    setProblem(null);
    onField(target.link.field, href.trim());
  };
  const upload = async (f: File | undefined) => {
    if (!f || !target.image) return;
    const bad = imageProblem(f);
    if (bad) return setProblem(t(bad === 'type' ? 'emails.image.badType' : 'emails.image.tooLarge'));
    setProblem(null);
    setUploading(true);
    try {
      const a = await uploadImage(f);
      setSrc(a.url);
      onField(target.image.field, a.url);
    } catch (e) {
      // Storage full: said here, next to the library button that makes room.
      if (uploadErrorKey(e) === 'emails.image.full') setProblem(`${t('emails.image.uploadFailed')} · ${t('emails.image.full')}`);
      else onUploadFailed(f.name, e);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="sticky top-0 z-10 flex flex-col gap-tight border-b border-border-default bg-bg-default px-block py-inline">
      <div className="flex flex-wrap items-center gap-inline">
        <span className="text-label font-medium">{t('emails.studio.block')}</span>
        <IconButton icon={ArrowUp} label={t('emails.studio.moveUp')} size="sm" onClick={() => onMove(-1)} disabled={first} />
        <IconButton icon={ArrowDown} label={t('emails.studio.moveDown')} size="sm" onClick={() => onMove(1)} disabled={last} />
        <IconButton icon={Trash2} label={t('emails.studio.remove')} size="sm" onClick={onRemove} />
        {target.image ? (
          <form onSubmit={applySrc} className="flex min-w-[320px] flex-1 items-center gap-tight">
            <Input size="sm" value={src} onChange={(e) => setSrc(e.target.value)} aria-label={t('emails.studio.imageUrl')} placeholder="https://" className="flex-1" />
            <Button size="sm" type="submit">
              {t('emails.studio.apply')}
            </Button>
            <input ref={fileInput} type="file" accept={IMAGE_ACCEPT} hidden onChange={(e) => (void upload(e.target.files?.[0]), (e.target.value = ''))} />
            <Button size="sm" icon={ImageUp} onClick={() => fileInput.current?.click()} loading={uploading}>
              {t('emails.image.uploadOne')}
            </Button>
            <Button size="sm" icon={Images} onClick={() => setLibrary(true)}>
              {t('emails.library.open')}
            </Button>
          </form>
        ) : null}
        {target.link ? (
          <form onSubmit={applyHref} className="flex min-w-[320px] flex-1 items-center gap-tight">
            <Input size="sm" value={href} onChange={(e) => setHref(e.target.value)} aria-label={t('emails.studio.linkUrl')} placeholder="https://" className="flex-1" />
            <Button size="sm" type="submit">
              {t('emails.studio.apply')}
            </Button>
          </form>
        ) : null}
      </div>
      {problem ? (
        <p role="alert" className="text-caption text-status-error">
          {problem}
        </p>
      ) : null}
      {target.image ? (
        <ImageLibrary
          open={library}
          onClose={() => setLibrary(false)}
          onPick={(a) => {
            setLibrary(false);
            setProblem(null);
            setSrc(a.url);
            onField(target.image!.field, a.url);
          }}
        />
      ) : null}
    </div>
  );
}

/** The conversation with the AI: the brief first, then change requests. Kept on this screen only. */
function Chat({ doc, access, onAnswer }: { doc: StudioDoc; access: Query<AiAccess>; onAnswer: (base: StudioDoc, answer: unknown) => number }) {
  const { t, lang } = useT();
  const [chat, setChat] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [usage, setUsage] = useState<AiUsageReport | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const a = access.data;
  const ready = a !== undefined && a.kind !== 'none';

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [chat, busy]);

  const send = async (text: string) => {
    const request = text.trim();
    if (!request || busy || !a || a.kind === 'none') return;
    const base = doc;
    setBusy(true);
    setError(null);
    setFailed(null);
    setInput('');
    setChat((c) => [...c, { role: 'user', content: request }]);
    try {
      const r = await host.draftEmail({
        ...(a.kind === 'worker' ? { via: 'api' as const } : { via: 'cli' as const, ...(a.cli ? { cli: a.cli } : {}) }),
        kind: 'studio',
        messages: aiTurns(chat, request),
        ...(base.spec.blocks.length ? { currentSpec: fullSpec(base) } : {}),
      });
      const n = onAnswer(base, r.spec);
      setUsage(r.usage);
      setChat((c) => [...c, { role: 'assistant', content: r.note || t('emails.studio.applied'), changed: n }]);
    } catch (e) {
      // The request goes back into the box; the failed turn leaves the conversation.
      setChat((c) => c.slice(0, -1));
      setInput(request);
      setFailed(request);
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(input);
    }
  };

  return (
    <aside aria-label={t('emails.studio.chat')} className="flex w-[300px] shrink-0 flex-col border-r border-border-default bg-bg-default">
      <div className="flex items-center gap-inline border-b border-border-default px-block py-control">
        <Sparkles size={16} strokeWidth={1.5} className="text-accent-default" aria-hidden />
        <h2 className="text-label font-semibold">{t('emails.studio.chat')}</h2>
      </div>
      <div ref={list} className="flex min-h-0 flex-1 flex-col gap-control overflow-y-auto p-block">
        {chat.length === 0 && !busy ? (
          <div className="flex flex-col gap-inline">
            <p className="text-body-sm text-text-muted">{doc.spec.blocks.length ? t('emails.studio.introEdit') : t('emails.studio.intro')}</p>
            <div className="flex flex-col items-start gap-tight">
              {EXAMPLES.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setInput(t(k))}
                  disabled={!ready}
                  className="max-w-full rounded-pill border border-border-default px-control py-tight text-left text-label hover:bg-bg-subtle disabled:opacity-60"
                >
                  {t(k)}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {chat.map((m, i) => (
          <div
            key={i}
            className={cx(
              'max-w-[92%] rounded-card px-control py-inline text-body-sm whitespace-pre-wrap break-words',
              m.role === 'user' ? 'self-end bg-bg-selected' : 'self-start border border-border-default bg-bg-subtle',
            )}
          >
            {m.content}
            {m.role === 'assistant' && m.changed !== undefined ? (
              <span className="mt-tight block text-caption text-text-muted">{t('emails.studio.changed', { n: m.changed })}</span>
            ) : null}
          </div>
        ))}
        {busy ? (
          <div role="status" className="flex items-center gap-inline self-start text-caption text-text-muted">
            <Spinner size={14} />
            {t('emails.studio.working')}
          </div>
        ) : null}
        {error ? <ProblemLine title={t('emails.studio.failed')} error={error} onRetry={failed ? () => void send(failed) : undefined} /> : null}
      </div>
      <div className="flex flex-col gap-inline border-t border-border-default p-block">
        {a === undefined ? (
          access.error ? (
            <ProblemLine title={t('mail.ai.checkFailed')} error={access.error} onRetry={access.retry} />
          ) : (
            <Skeleton className="h-16 w-full" />
          )
        ) : a.kind === 'none' ? (
          <p className="flex flex-wrap items-center gap-inline text-body-sm text-text-muted">
            {t('mail.ai.off')}
            <Link to={paths.settings('ai')} className="font-medium text-accent-hover hover:underline">
              {t('mail.ai.setup')}
            </Link>
          </p>
        ) : null}
        <form onSubmit={submit} className="flex flex-col gap-inline">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKey}
            rows={3}
            maxLength={4000}
            disabled={!ready || busy}
            aria-label={t('emails.studio.request')}
            placeholder={doc.spec.blocks.length ? t('emails.studio.requestEdit') : t('emails.studio.requestNew')}
            className="w-full resize-none rounded-control border border-border-default bg-bg-default px-control py-inline text-body-sm outline-none placeholder:text-text-muted focus:border-accent-default focus:ring-2 focus:ring-focus-ring/20 disabled:bg-bg-subtle"
          />
          {usage ? <p className="truncate text-caption text-text-muted" title={usageText(usage, t, lang)}>{usageText(usage, t, lang)}</p> : null}
          <div className="flex items-center justify-between gap-inline">
            <span className="truncate text-caption text-text-muted">{t('emails.studio.enterHint')}</span>
            <Button size="sm" variant="primary" icon={Sparkles} type="submit" disabled={!ready || !input.trim()} loading={busy}>
              {t('emails.studio.send')}
            </Button>
          </div>
        </form>
      </div>
    </aside>
  );
}

