import { createContext, useContext, useId, type ReactNode } from 'react';
import { cx } from './cx';

interface FieldControl {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
}

const FieldCtx = createContext<FieldControl | null>(null);

/** Input, Textarea and Select inside a Field pick up its id, description and invalid state. */
export function useFieldControl(own: { id?: string; invalid?: boolean; required?: boolean; 'aria-describedby'?: string }) {
  const field = useContext(FieldCtx);
  const invalid = own.invalid ?? field?.invalid ?? false;
  return {
    id: own.id ?? field?.id,
    'aria-describedby': [own['aria-describedby'], field?.describedBy].filter(Boolean).join(' ') || undefined,
    'aria-invalid': invalid || undefined,
    required: own.required ?? field?.required,
  };
}

export interface FieldProps {
  label: ReactNode;
  /** Help line under the control. Hidden while an error shows. */
  hint?: ReactNode;
  /** Error line; marks the control invalid. */
  error?: ReactNode;
  required?: boolean;
  className?: string;
  children: ReactNode;
}

export function Field({ label, hint, error, required = false, className, children }: FieldProps) {
  const base = useId();
  const id = `${base}-control`;
  const noteId = `${base}-note`;
  const note = error || hint;
  return (
    <div className={cx('flex flex-col gap-tight', className)}>
      <label htmlFor={id} className="text-label font-medium">
        {label}
      </label>
      <FieldCtx.Provider value={{ id, describedBy: note ? noteId : undefined, invalid: Boolean(error), required }}>{children}</FieldCtx.Provider>
      {note ? (
        <p id={noteId} role={error ? 'alert' : undefined} className={cx('text-caption', error ? 'text-status-error' : 'text-text-muted')}>
          {note}
        </p>
      ) : null}
    </div>
  );
}
