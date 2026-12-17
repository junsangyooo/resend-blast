import { useMemo, useRef, useState } from 'react';
import { FileCode2, ImageUp, Images, Upload } from 'lucide-react';
import { Button, Spinner, useToast } from '../../components/ui';
import { fileSize } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { IMAGE_ACCEPT, imageProblem, uploadImage } from './assets';
import { ImageLibrary, uploadErrorKey } from './ImageLibrary';
import { REMOVED_KINDS, baseName, localImages, replaceLocalImages, sanitizeEmailHtml, type SanitizeReport } from './html';
import { LIMITS } from './model';

interface Props {
  html: string;
  onHtml: (html: string) => void;
  disabled?: boolean;
}

/** Uploaded HTML: pick the file, then upload the images it points at on this computer. */
export function HtmlSource({ html, onHtml, disabled }: Props) {
  const { t, lang } = useT();
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; size: number; removed: SanitizeReport['kinds'] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [library, setLibrary] = useState(false);
  const missing = useMemo(() => (html ? localImages(html) : []), [html]);
  // '스크립트 2 · 폼 1 제거': what the upload lost, by kind.
  const removedParts = file ? REMOVED_KINDS.filter((k) => file.removed[k]).map((k) => t(`emails.html.removed.${k}`, { n: file.removed[k]! })) : [];
  const removedText = removedParts.length ? t('emails.html.removed', { items: removedParts.join(' · ') }) : null;

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setProblem(null);
    if (!/\.html?$/i.test(f.name) && f.type !== 'text/html') {
      setProblem(t('emails.html.notHtml'));
      return;
    }
    const text = await f.text();
    if (text.length > LIMITS.html) {
      setProblem(t('emails.html.tooLarge', { size: fileSize(LIMITS.html, lang) }));
      return;
    }
    const clean = sanitizeEmailHtml(text);
    setFile({ name: f.name, size: f.size, removed: clean.kinds });
    onHtml(clean.html);
  };

  const addImages = async (list: FileList | null) => {
    if (!list?.length) return;
    const uploaded = new Map<string, string>();
    const files = Array.from(list);
    setUploading(files.length);
    for (const f of files) {
      const bad = imageProblem(f);
      if (bad) {
        toast({ tone: 'error', message: `${f.name} · ${t(bad === 'type' ? 'emails.image.badType' : 'emails.image.tooLarge')}` });
      } else {
        try {
          const a = await uploadImage(f);
          uploaded.set(baseName(f.name), a.url);
        } catch (e) {
          const key = uploadErrorKey(e);
          // Storage full: the library is where images are deleted to make room.
          toast({
            tone: 'error',
            message: `${f.name} · ${t('emails.image.uploadFailed')} · ${t(key)}`,
            action: key === 'emails.image.full' ? { label: t('emails.library.open'), onClick: () => setLibrary(true) } : undefined,
          });
        }
      }
      setUploading((n) => n - 1);
    }
    if (uploaded.size) onHtml(replaceLocalImages(html, uploaded).html);
  };

  return (
    <div className="flex flex-col gap-control">
      <input ref={fileInput} type="file" accept=".html,.htm,text/html" hidden onChange={(e) => (void pick(e.target.files?.[0]), (e.target.value = ''))} />
      <input ref={imageInput} type="file" accept={IMAGE_ACCEPT} multiple hidden onChange={(e) => (void addImages(e.target.files), (e.target.value = ''))} />
      {html ? (
        <div className="flex items-center gap-inline rounded-card border border-border-default bg-bg-default px-control py-inline">
          <FileCode2 size={18} strokeWidth={1.5} className="shrink-0 text-icon-default" aria-hidden />
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="truncate text-label font-medium">{file?.name ?? t('emails.html.current')}</span>
            {file ? <span className="text-caption text-text-muted">{fileSize(file.size, lang)}</span> : null}
            {file && removedText ? <span className="text-caption text-status-warning">{removedText}</span> : null}
          </span>
          <Button size="sm" icon={Upload} onClick={() => fileInput.current?.click()} disabled={disabled}>
            {t('emails.html.replace')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-inline rounded-card border border-dashed border-border-default bg-bg-default p-block">
          <span className="text-label font-medium">{t('emails.html.pickTitle')}</span>
          <span className="text-caption text-text-muted">{t('emails.html.pickHint')}</span>
          <Button icon={Upload} onClick={() => fileInput.current?.click()} disabled={disabled}>
            {t('emails.html.pick')}
          </Button>
        </div>
      )}
      {problem ? (
        <p role="alert" className="text-caption text-status-error">
          {problem}
        </p>
      ) : null}
      {missing.length ? (
        <div className="flex flex-col gap-tight rounded-card bg-bg-warning px-control py-inline">
          <span className="text-label font-medium text-status-warning">{t('emails.image.local', { n: missing.length })}</span>
          <span className="truncate text-caption text-text-muted" title={missing.join(', ')}>
            {missing.map(baseName).join(', ')}
          </span>
          <div className="flex items-center gap-inline">
            <Button size="sm" icon={ImageUp} onClick={() => imageInput.current?.click()} disabled={disabled || uploading > 0}>
              {t('emails.image.upload')}
            </Button>
            {uploading ? (
              <span className="flex items-center gap-tight text-caption text-text-muted" role="status">
                <Spinner size={12} />
                {t('emails.image.uploading', { n: uploading })}
              </span>
            ) : (
              <span className="text-caption text-text-muted">{t('emails.image.matchHint')}</span>
            )}
            <span className="flex-1" />
            <Button size="sm" variant="ghost" icon={Images} onClick={() => setLibrary(true)}>
              {t('emails.library.open')}
            </Button>
          </div>
        </div>
      ) : null}
      <ImageLibrary open={library} onClose={() => setLibrary(false)} />
    </div>
  );
}
