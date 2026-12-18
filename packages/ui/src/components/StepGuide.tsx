import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { Button, Dialog, useToast } from './ui';
import { openExternal } from '../lib/api';
import { useT } from '../lib/i18n';

/**
 * One step of a connection guide: an action, and what the person needs for it without leaving the app (the page to
 * open, the value to paste elsewhere, one fact).
 */
export interface GuideStep {
  /** The action, one line. */
  text: ReactNode;
  /** One short line under it: what to pick, what comes back. */
  fact?: ReactNode;
  /** A page opened in the system browser. A null url keeps the button off (the value it is built from is missing). */
  link?: { label: ReactNode; url: string | null };
  /** Values pasted elsewhere (a command, a URL, name servers): each shown with a copy button, named when several differ. */
  copy?: string | readonly (string | CopyItem)[];
  /** A picture of the other site's screen with the spot to press marked: opens full size when selected. */
  picture?: GuidePicture;
  /** Anything else this step shows (a table). */
  more?: ReactNode;
}

export interface GuidePicture {
  src: string;
  /** What the picture shows, for screen readers and as the full-size view's title. */
  alt: string;
}

export interface CopyItem {
  /** What the value is for (the CLI a command installs). */
  label: string;
  value: string;
}

/**
 * Numbered steps (number badges only, no 'Step'). Shared by every connection guide. `choices`: the items are
 * alternatives (one cause or the other), not an order: a list with a dot instead of numbers.
 */
export function StepGuide({ steps, label, choices = false }: { steps: readonly GuideStep[]; label?: string; choices?: boolean }) {
  const List = choices ? 'ul' : 'ol';
  return (
    <List aria-label={label} className="flex flex-col gap-control rounded-card border border-border-default p-block">
      {steps.map((s, i) => (
        <li key={i} className="flex items-start gap-control">
          <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-pill bg-bg-selected text-caption font-semibold text-accent-hover">
            {choices ? <span className="size-1.5 rounded-pill bg-accent-hover" /> : i + 1}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-inline pt-hair text-body">
            <span>{s.text}</span>
            {s.fact ? <span className="text-body-sm text-text-muted">{s.fact}</span> : null}
            {s.copy !== undefined
              ? (typeof s.copy === 'string' ? [s.copy] : s.copy).map((v) => (typeof v === 'string' ? <CopyValue key={v} value={v} /> : <CopyValue key={v.value} value={v.value} label={v.label} />))
              : null}
            {s.link ? (
              <span>
                <Button size="sm" icon={ExternalLink} disabled={!s.link.url} onClick={() => s.link?.url && openExternal(s.link.url)}>
                  {s.link.label}
                </Button>
              </span>
            ) : null}
            {s.picture ? <Picture {...s.picture} /> : null}
            {s.more}
          </div>
        </li>
      ))}
    </List>
  );
}

/** The picture at the column's width; selecting it shows it at full size (the column shrinks small labels). */
function Picture({ src, alt }: GuidePicture) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="block w-full cursor-zoom-in overflow-hidden rounded-control border border-border-default" aria-label={`${alt} · ${t('settings.picture.enlarge')}`} onClick={() => setOpen(true)}>
        <img src={src} alt={alt} className="block w-full" />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={alt} size="lg">
        <img src={src} alt="" className="block w-full rounded-control border border-border-default" />
      </Dialog>
    </>
  );
}

/** A value with its copy button. A command stays on one line and scrolls sideways: a wrap mid-word reads as two. */
export function CopyValue({ value, label }: { value: string; label?: string }) {
  const { t } = useT();
  const toast = useToast();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const h = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(h);
  }, [done]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
    } catch {
      toast({ tone: 'error', message: t('settings.copy.failed') });
    }
  };
  return (
    <span className="flex min-w-0 items-center gap-inline">
      {label ? <span className="w-24 shrink-0 text-caption text-text-muted">{label}</span> : null}
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-control bg-bg-subtle px-control py-inline font-code text-caption select-all">{value}</code>
      <Button size="sm" icon={done ? Check : Copy} aria-label={`${t('settings.copy.label')} ${value}`} onClick={() => void copy()}>
        {done ? t('settings.copy.done') : t('settings.copy.label')}
      </Button>
    </span>
  );
}
