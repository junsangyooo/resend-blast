import { useEffect, useRef, type CSSProperties, type Ref } from 'react';
import { openExternal } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { cx } from '../../components/ui';

export interface MailFrameProps {
  /** A document from `frameDocument` / `buildFrameDoc` (CSP inside). */
  doc: string;
  title: string;
  /** content: grow to the document's height (also while it is edited). fill: take the container's height. */
  fit?: 'content' | 'fill';
  /** external: link clicks open the default browser. inert: links never navigate (editors). */
  links?: 'external' | 'inert';
  /** Runs after each load with the frame's document (editors attach their listeners here). */
  onDocument?: (doc: Document) => void;
  /** The document's height, whenever it changes (fit = content). */
  onHeight?: (px: number) => void;
  frameRef?: Ref<HTMLIFrameElement>;
  className?: string;
  style?: CSSProperties;
}

const MIN_HEIGHT = 120;

/**
 * '외부 이미지 차단 · 이미지 보기' for a frame built without `allowRemote`: remote images (tracking pixels among them)
 * load only after the person asks. The reader, email previews and approval cards all use this one control.
 */
export function RemoteImagesNote({ onShow }: { onShow: () => void }) {
  const { t } = useT();
  return (
    <>
      <span className="text-text-muted">{t('mail.reader.imagesBlocked')}</span>
      <button type="button" className="rounded-control text-accent-hover hover:underline" onClick={onShow}>
        {t('mail.reader.showImages')}
      </button>
    </>
  );
}

/**
 * The one place mail HTML is shown. The sandbox never allows scripts; allow-same-origin only lets this screen
 * size the frame and handle clicks (the CSP in the document blocks everything else).
 */
export function MailFrame({ doc, title, fit = 'content', links = 'external', onDocument, onHeight, frameRef, className, style }: MailFrameProps) {
  const own = useRef<HTMLIFrameElement | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const cb = useRef({ onDocument, onHeight, links, fit });
  cb.current = { onDocument, onHeight, links, fit };

  useEffect(() => () => observer.current?.disconnect(), []);

  const setRef = (el: HTMLIFrameElement | null) => {
    own.current = el;
    if (typeof frameRef === 'function') frameRef(el);
    else if (frameRef) (frameRef as { current: HTMLIFrameElement | null }).current = el;
  };

  const onLoad = () => {
    const frame = own.current;
    const d = frame?.contentDocument;
    if (!frame || !d) return;
    observer.current?.disconnect();
    if (cb.current.fit === 'content') {
      const size = () => {
        const h = Math.max(d.documentElement.scrollHeight, MIN_HEIGHT);
        frame.style.height = `${h}px`;
        cb.current.onHeight?.(h);
      };
      size();
      if (typeof ResizeObserver !== 'undefined' && d.body) {
        observer.current = new ResizeObserver(size);
        observer.current.observe(d.body);
      }
    }
    d.addEventListener('click', (e) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a) return;
      e.preventDefault();
      if (cb.current.links === 'external') openExternal(a.href);
    });
    cb.current.onDocument?.(d);
  };

  return (
    <iframe
      ref={setRef}
      title={title}
      sandbox="allow-same-origin"
      srcDoc={doc}
      onLoad={onLoad}
      style={style}
      className={cx('block w-full border-0 bg-bg-default', fit === 'fill' && 'h-full', className)}
    />
  );
}
