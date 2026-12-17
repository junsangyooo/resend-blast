import { useId, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cx } from '../../components/ui';
import { useT } from '../../lib/i18n';
import { addAddresses, isAddress, splitAddresses } from './model';

interface Props {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Buttons at the end of the row (참조·숨은참조 toggles). */
  trailing?: ReactNode;
}

/**
 * Address chips. Enter, comma, semicolon, Tab and leaving the field turn the typed text into chips; a paste
 * of many addresses becomes many chips; Backspace in an empty field removes the last one. Invalid addresses
 * stay as red chips so they can be fixed (the composer refuses to send them).
 */
export function RecipientField({ label, values, onChange, disabled, autoFocus, trailing }: Props) {
  const { t } = useT();
  const id = useId();
  const [text, setText] = useState('');

  const commit = (raw: string) => {
    const added = splitAddresses(raw);
    if (added.length) onChange(addAddresses(values, added));
    setText('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.key === 'Enter' || e.key === ',' || e.key === ';' || (e.key === 'Tab' && text.trim())) && !e.nativeEvent.isComposing) {
      if (!text.trim()) return;
      e.preventDefault();
      commit(text);
    } else if (e.key === 'Backspace' && !text && values.length) {
      onChange(values.slice(0, -1));
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text/plain');
    if (!/[\s,;]/.test(pasted.trim())) return;
    e.preventDefault();
    commit(`${text} ${pasted}`);
  };

  const invalidCount = values.filter((a) => !isAddress(a)).length;

  return (
    <div className="flex min-h-[38px] items-start gap-control border-b border-border-default py-tight">
      <label htmlFor={id} className="w-[88px] shrink-0 pt-[7px] text-label text-text-muted">
        {label}
      </label>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-tight py-hair">
        {values.map((a) => {
          const bad = !isAddress(a);
          return (
            <span
              key={a}
              className={cx(
                'inline-flex h-[26px] max-w-full items-center gap-hair rounded-pill border pr-hair pl-inline text-label',
                bad ? 'border-status-error text-status-error' : 'border-border-default bg-bg-subtle',
              )}
              title={bad ? t('compose.to.invalid') : undefined}
            >
              <span className="truncate">{a}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={t('compose.to.remove', { address: a })}
                onClick={() => onChange(values.filter((x) => x !== a))}
                className="flex size-5 shrink-0 items-center justify-center rounded-pill text-icon-default hover:bg-bg-sidebar"
              >
                <X size={12} strokeWidth={2} aria-hidden />
              </button>
            </span>
          );
        })}
        <input
          id={id}
          value={text}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(e) => {
            const v = e.target.value;
            // Typing a separator after an address commits it (mobile keyboards send no key events).
            if (/[,;]\s*$/.test(v)) commit(v);
            else setText(v);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => text.trim() && commit(text)}
          aria-invalid={invalidCount > 0 || undefined}
          className="h-[26px] min-w-[160px] flex-1 bg-transparent text-body outline-none placeholder:text-text-muted"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {trailing ? <div className="flex shrink-0 items-center gap-tight pt-[3px]">{trailing}</div> : null}
    </div>
  );
}
