import { useId } from 'react';
import type { Signature } from '@email-blast/api';
import { Field, Select, Skeleton, Textarea } from '../../components/ui';
import { useT } from '../../lib/i18n';
import type { Query } from '../../lib/query';
import { ProblemLine } from '../compose';
import { LIMITS } from './model';

interface Props {
  body: string;
  signatureId: string | null;
  signatures: Query<Signature[]>;
  onBody: (body: string) => void;
  onSignature: (id: string | null) => void;
}

/** Text mail: the body as typed and the signature under it (rendered by the Worker like one-to-one mail). */
export function TextSource({ body, signatureId, signatures, onBody, onSignature }: Props) {
  const { t } = useT();
  const bodyId = useId();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-block">
      <div className="flex min-h-0 flex-1 flex-col gap-tight">
        <label htmlFor={bodyId} className="text-label font-medium">
          {t('emails.text.body')}
        </label>
        <Textarea
          id={bodyId}
          value={body}
          maxLength={LIMITS.body}
          onChange={(e) => onBody(e.target.value)}
          placeholder={t('emails.text.placeholder')}
          className="min-h-[240px] flex-1 [&>textarea]:h-full [&>textarea]:resize-none"
        />
      </div>
      <Field label={t('compose.signature.label')}>
        {signatures.data === undefined ? (
          signatures.error ? (
            <ProblemLine title={t('compose.signaturesFailed')} error={signatures.error} onRetry={signatures.retry} />
          ) : (
            <Skeleton className="h-[38px] w-full" />
          )
        ) : (
          <Select value={signatureId ?? ''} onChange={(e) => onSignature(e.target.value || null)}>
            <option value="">{t('compose.signature.none')}</option>
            {signatures.data.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </div>
  );
}
