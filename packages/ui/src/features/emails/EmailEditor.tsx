import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArrowLeft, Copy, FileCode2, MoreHorizontal, Send, Trash2 } from 'lucide-react';
import type { Settings, TemplateKind } from '@email-blast/api';
import type { Brand } from '@email-blast/core/brand';
import { renderTemplate } from '@email-blast/core/blocks';
import { brandFromSettings } from '@email-blast/core/brand';
import { composeBodies, signatureBlock } from '@email-blast/core/mime';
import { emptyHistory, redo, undo, type History } from '@email-blast/core/studio-history';
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, IconButton, Input, Menu, Skeleton, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { clockTime } from '../../lib/format';
import { useT, type Key } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { ProblemLine } from '../compose';
import { useAutosave } from '../compose/useAutosave';
import { useAiAccess } from '../mail/ai';
import { AutoFooter } from '../bulk/AutoFooter';
import { useMailMeta } from '../mail/mailbox';
import { frameDocument, hasRemoteImages } from '../mail/parse';
import { RemoteImagesNote } from '../mail/MailFrame';
import { EmailPreview } from './EmailPreview';
import { KIND_META } from './EmailList';
import { HtmlSource } from './HtmlSource';
import { blankEmail, checkEmail, fromTemplate, LIMITS, toInput, withPreheader, type EmailProblem, type EmailState } from './model';
import { Studio, type StudioChange } from './Studio';
import { EMPTY_SPEC, fullSpec, step, type StudioDoc } from './studioDoc';
import { TestSendDialog } from './TestSendDialog';
import { TextSource } from './TextSource';

const PROBLEM_KEY: Record<EmailProblem, Key> = {
  subject_missing: 'emails.problem.subject',
  content_missing: 'emails.problem.content',
  too_long: 'emails.problem.tooLong',
};

const EMAIL_WIDTH = 600;

/** Emails whose preview the person let load remote images this session (by id): not asked again on reopening. */
const remoteAllowed = new Set<string>();

/** /emails/:id, or /emails/new?kind=… until the first save. Loads once; the route id may change under it after creating. */
export function EmailEditor({ routeId, kind }: { routeId: string | null; kind: TemplateKind }) {
  const { t } = useT();
  const [initialId] = useState(routeId);
  const loaded = useQuery(initialId ? () => api.getTemplate(initialId) : null, [initialId]);
  if (initialId && !loaded.data) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-[61px] items-center gap-control border-b border-border-default px-section">
          <BackLink />
          <h1 className="sr-only">{t('emails.title')}</h1>
          {loaded.error ? null : <Skeleton className="h-6 w-64" />}
        </div>
        {loaded.error ? (
          <ErrorState title={t('emails.openFailed')} error={loaded.error} onRetry={loaded.retry} className="flex-1" />
        ) : (
          <div aria-busy="true" className="flex flex-1 gap-section p-section">
            <Skeleton className="h-full w-[320px]" />
            <Skeleton className="h-full flex-1" />
          </div>
        )}
      </div>
    );
  }
  return <Editor initial={loaded.data ? fromTemplate(loaded.data) : blankEmail(kind)} />;
}

function BackLink() {
  const { t } = useT();
  return (
    <Link to={paths.emails()} aria-label={t('emails.back')} title={t('emails.back')} className="rounded-control p-tight text-icon-default hover:bg-bg-subtle">
      <ArrowLeft size={18} strokeWidth={1.5} aria-hidden />
    </Link>
  );
}

function Editor({ initial }: { initial: EmailState }) {
  const { t, lang } = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const { settings } = useMailMeta();
  const [state, setState] = useState(initial);
  const [version, setVersion] = useState(0);
  const [history, setHistory] = useState<History<StudioDoc>>(emptyHistory);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const idRef = useRef(initial.id);
  const [allowRemote, setAllowRemote] = useState(() => initial.id !== null && remoteAllowed.has(initial.id));
  const showRemote = () => {
    if (idRef.current) remoteAllowed.add(idRef.current);
    setAllowRemote(true);
  };
  const signatures = useQuery(state.kind === 'text' ? () => api.signatures() : null, [state.kind]);
  const access = useAiAccess(state.kind === 'studio');
  const brand = useMemo(() => (settings.data ? brandOf(settings.data) : null), [settings.data]);
  // The email as the preview shows it and a send carries it, before the purpose's additions.
  // Listed field by field: renaming the email does not rebuild it.
  const content = useMemo(
    () => mailContent(state, signatures.data, brand),
    [state.kind, state.html, state.preheader, state.body, state.signatureId, state.spec, state.subject, signatures.data, brand],
  );
  const footer = <AutoFooter purpose="notice" template={content} />;

  const autosave = useAutosave(state, version, async (s) => {
    const saved = await api.saveTemplate(toInput(s, t('emails.untitled')), idRef.current ?? undefined);
    if (!idRef.current) {
      idRef.current = saved.id;
      setState((x) => ({ ...x, id: saved.id }));
      // Same editor, real address (the conversation and undo history stay).
      navigate(paths.emails(saved.id), { replace: true, state: { editorKey: 'new' } });
    }
  });

  const edit = (patch: Partial<EmailState>) => {
    setState((s) => ({ ...s, ...patch }));
    setVersion((v) => v + 1);
  };

  // Studio: every change goes through the undo history.
  const doc: StudioDoc = { spec: state.spec ?? EMPTY_SPEC, subject: state.subject, preheader: state.preheader };
  const applyDoc = (next: StudioDoc) => edit({ spec: next.spec, subject: next.subject, preheader: next.preheader });
  const changeDoc = (next: StudioDoc, change: StudioChange) => {
    setHistory((h) => step(h, change.kind, change.unit, doc, next));
    applyDoc(next);
  };
  const back = () => {
    const r = undo(history);
    if (!r) return;
    setHistory(r.history);
    applyDoc(r.state);
  };
  const forward = () => {
    const r = redo(history);
    if (!r) return;
    setHistory(r.history);
    applyDoc(r.state);
  };
  const setField = (field: 'subject' | 'preheader', value: string) => {
    if (state.kind === 'studio') changeDoc({ ...doc, [field]: value }, { kind: 'hand', unit: field });
    else edit({ [field]: value });
  };

  const problems = checkEmail(state);
  const canTest = problems.length === 0;

  const onKeyDown = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && k === 's') {
      e.preventDefault();
      void autosave.flush().catch(() => undefined);
      return;
    }
    // Undo/redo for the studio when focus is not in a text field (fields keep their own undo).
    const inField = (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]');
    if (state.kind === 'studio' && !inField && (e.metaKey || e.ctrlKey) && (k === 'z' || k === 'y')) {
      e.preventDefault();
      if (k === 'y' || e.shiftKey) forward();
      else back();
    }
  };

  const duplicate = async () => {
    try {
      await autosave.flush();
      const copy = await api.duplicateTemplate(idRef.current!);
      navigate(paths.emails(copy.id));
      toast({ tone: 'success', message: t('emails.duplicated', { name: copy.name }) });
    } catch (e) {
      toast({ tone: 'error', message: `${t('emails.duplicateFailed')} · ${t(errorKey(e))}` });
    }
  };

  const savedTime = autosave.savedAt ? clockTime(autosave.savedAt, lang) : undefined;
  const status =
    autosave.status === 'saving' ? t('emails.save.saving') : autosave.status === 'pending' ? t('emails.save.pending') : autosave.status === 'saved' && savedTime ? t('emails.save.saved', { time: savedTime }) : null;
  const meta = KIND_META[state.kind];
  const name = state.name || state.subject || t('emails.untitled');

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <header className="flex min-h-[61px] shrink-0 items-center gap-control border-b border-border-default px-section py-control">
        <BackLink />
        <h1 className="sr-only">{name}</h1>
        <Input
          value={state.name}
          maxLength={LIMITS.name}
          onChange={(e) => edit({ name: e.target.value })}
          placeholder={state.subject || t('emails.untitled')}
          aria-label={t('emails.name')}
          className="w-[320px] min-w-0 border-transparent text-heading-2 font-semibold hover:border-border-default"
        />
        <Badge tone={meta.tone} className="gap-tight">
          <meta.icon size={12} strokeWidth={1.75} aria-hidden />
          {t(meta.label)}
        </Badge>
        <span className="flex min-w-0 flex-1 items-center gap-tight text-caption text-text-muted" aria-live="polite">
          {autosave.status === 'saving' ? <Spinner size={12} /> : null}
          {status}
        </span>
        <Button icon={Send} onClick={() => setTesting(true)} disabled={!canTest} title={canTest ? undefined : t(PROBLEM_KEY[problems[0]!])}>
          {t('emails.test.title')}
        </Button>
        <Menu
          align="end"
          trigger={(p) => <IconButton {...p} icon={MoreHorizontal} label={t('emails.more')} disabled={!idRef.current} />}
          items={[
            { id: 'copy', label: t('emails.duplicate'), icon: Copy, onSelect: () => void duplicate() },
            { id: 'delete', label: t('common.delete'), icon: Trash2, danger: true, onSelect: () => setRemoving(true) },
          ]}
        />
      </header>

      <div className="flex shrink-0 flex-wrap items-end gap-control border-b border-border-default px-section py-control">
        <label className="flex min-w-[240px] flex-1 flex-col gap-tight">
          <span className="text-label font-medium">{t('emails.subject')}</span>
          <Input value={state.subject} maxLength={LIMITS.subject} onChange={(e) => setField('subject', e.target.value)} placeholder={t('emails.subjectPlaceholder')} />
        </label>
        {state.kind !== 'text' ? (
          <label className="flex min-w-[240px] flex-1 flex-col gap-tight">
            <span className="text-label font-medium">{t('emails.preheader')}</span>
            <Input value={state.preheader} maxLength={LIMITS.preheader} onChange={(e) => setField('preheader', e.target.value)} placeholder={t('emails.preheaderPlaceholder')} />
          </label>
        ) : null}
      </div>
      {autosave.status === 'error' ? (
        <div className="border-b border-border-default px-section py-inline">
          <ProblemLine title={t('emails.save.failed')} error={autosave.error} onRetry={autosave.retry} />
        </div>
      ) : null}

      {state.kind === 'studio' ? (
        brand ? (
          <Studio
            doc={doc}
            onChange={changeDoc}
            brand={brand}
            below={footer}
            access={access}
            canUndo={history.past.length > 0}
            canRedo={history.future.length > 0}
            onUndo={back}
            onRedo={forward}
            allowRemote={allowRemote}
            onShowRemote={showRemote}
          />
        ) : settings.error ? (
          <ErrorState title={t('emails.settingsFailed')} error={settings.error} onRetry={settings.retry} className="flex-1" />
        ) : (
          <Skeleton className="m-section flex-1" />
        )
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className={state.kind === 'text' ? 'flex w-[400px] shrink-0 flex-col overflow-y-auto border-r border-border-default p-section' : 'w-[360px] shrink-0 overflow-y-auto border-r border-border-default p-section'}>
            {state.kind === 'html' ? (
              <HtmlSource html={state.html} onHtml={(html) => edit({ html })} />
            ) : (
              <TextSource
                body={state.body}
                signatureId={state.signatureId}
                signatures={signatures}
                onBody={(body) => edit({ body })}
                onSignature={(signatureId) => edit({ signatureId })}
              />
            )}
          </div>
          <StaticPreview kind={state.kind} html={content.html} subject={state.subject} below={footer} allowRemote={allowRemote} onShowRemote={showRemote} />
        </div>
      )}

      <TestSendDialog
        open={testing}
        onClose={() => setTesting(false)}
        name={name}
        subject={state.subject}
        content={content}
        prepare={async () => {
          await autosave.flush();
          return idRef.current!;
        }}
      />
      <ConfirmDialog
        open={removing}
        title={t('emails.deleteTitle', { name })}
        description={t('emails.deleteText')}
        confirmLabel={t('common.delete')}
        onClose={() => setRemoving(false)}
        onConfirm={async () => {
          await autosave.stop();
          try {
            await api.deleteTemplate(idRef.current!);
          } catch (e) {
            autosave.resume();
            throw e;
          }
          navigate(paths.emails());
        }}
      />
    </div>
  );
}

function brandOf(s: Settings) {
  const from = s.sending.defaultFrom;
  return brandFromSettings(s.brand, { senderDomain: from ? from.slice(from.lastIndexOf('@') + 1) : undefined });
}

/**
 * The email's HTML and text as saved and sent, before a send's purpose adds its subject prefix and unsubscribe line
 * (the HTML upload with its preheader, the text with its signature, the studio's blocks rendered with the brand).
 */
function mailContent(state: EmailState, signatures: Signature[] | undefined, brand: Brand | null): { html: string; text: string } {
  if (state.kind === 'html') return { html: state.html ? withPreheader(state.html, state.preheader) : '', text: '' };
  if (state.kind === 'text') {
    if (!state.body.trim()) return { html: '', text: '' };
    const sig = state.signatureId ? signatures?.find((s) => s.id === state.signatureId) : undefined;
    const bodies = composeBodies({ text: state.body, html: null, blocks: sig ? [signatureBlock(sig)] : [] });
    return { html: bodies.html, text: bodies.text };
  }
  if (!brand || !state.spec?.blocks.length) return { html: '', text: '' };
  return { html: renderTemplate(fullSpec({ spec: state.spec, subject: state.subject, preheader: state.preheader }), brand), text: '' };
}

type Signature = { id: string; text: string; logoUrl: string | null };

interface StaticPreviewProps {
  kind: TemplateKind;
  html: string;
  subject: string;
  below: ReactNode;
  allowRemote: boolean;
  onShowRemote: () => void;
}

/** Uploaded HTML or text mail, as it will be sent (scripts never run; links open in the browser; remote images on request). */
function StaticPreview({ kind, html, subject, below, allowRemote, onShowRemote }: StaticPreviewProps) {
  const { t } = useT();
  const doc = useMemo(() => frameDocument({ html, text: null }, { allowRemote }), [html, allowRemote]);
  if (!html) {
    return (
      <EmptyState
        icon={FileCode2}
        title={t('emails.preview.empty')}
        description={kind === 'html' ? t('emails.preview.emptyHtml') : t('emails.preview.emptyText')}
        className="min-w-0 flex-1 bg-bg-sidebar"
      />
    );
  }
  return (
    <EmailPreview
      doc={doc}
      title={subject || t('emails.untitled')}
      width={EMAIL_WIDTH}
      above={!allowRemote && hasRemoteImages(html) ? <RemoteImagesNote onShow={onShowRemote} /> : null}
      below={below}
    />
  );
}
