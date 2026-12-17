import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MailFrame } from '../mail/MailFrame';

const GUTTER = 48;

interface Props {
  doc: string;
  title: string;
  /** Email body width in px (600 standard, 680 wide). */
  width: number;
  links?: 'external' | 'inert';
  onDocument?: (doc: Document) => void;
  /** Shown above the frame (e.g. the studio's selection bar). */
  top?: ReactNode;
  /** Shown over the frame at its width (the remote images switch). */
  above?: ReactNode;
  /** Shown under the frame at its width (e.g. the line a send adds after the email). */
  below?: ReactNode;
  /** A new value reloads the frame even when the document text is the same (undo to the shown state). */
  frameKey?: number;
}

/**
 * The email at its real width (the document lays out at `width`), scaled down to fit a narrow pane so a
 * 1100px window still shows the whole width.
 */
export function EmailPreview({ doc, title, width, links = 'external', onDocument, top, above, below, frameKey }: Props) {
  const pane = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(width + GUTTER);
  const [height, setHeight] = useState(400);

  useEffect(() => {
    const el = pane.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setRoom(el.clientWidth));
    ro.observe(el);
    setRoom(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const scale = Math.min(1, Math.max(0.5, (room - GUTTER) / width));
  return (
    <div ref={pane} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-bg-sidebar">
      {top}
      <div className="flex flex-col items-center gap-block px-section py-section">
        {above ? (
          <div style={{ width: width * scale }} className="flex flex-wrap items-center gap-x-inline text-caption">
            {above}
          </div>
        ) : null}
        <div style={{ width: width * scale, height: height * scale }} className="shrink-0 overflow-hidden rounded-card shadow-overlay">
          <div style={{ width, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
            <MailFrame key={frameKey} doc={doc} title={title} links={links} onDocument={onDocument} onHeight={setHeight} />
          </div>
        </div>
        {below ? <div style={{ width: width * scale }}>{below}</div> : null}
      </div>
    </div>
  );
}
