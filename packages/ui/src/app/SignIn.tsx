import { useState, type FormEvent } from 'react';
import { ApiError, type AppConfig } from '@email-blast/api';
import { Button, Field, Input } from '../components/ui';
import { host } from '../lib/api';
import { useT, type Key } from '../lib/i18n';

export type SignInProblem = 'wrong' | 'limited' | 'unset' | 'network';

const MESSAGE: Record<SignInProblem, Key> = {
  wrong: 'app.signIn.wrong',
  limited: 'app.signIn.limited',
  unset: 'app.signIn.unset',
  network: 'app.signIn.network',
};

/** POST /auth/login failure → phrase: 401 wrong password, 429 rate limit, 503 no password set, anything else the server. */
export function signInProblem(e: unknown): SignInProblem {
  if (!(e instanceof ApiError)) return 'network';
  if (e.status === 401) return 'wrong';
  if (e.status === 429) return 'limited';
  if (e.status === 503) return 'unset';
  return 'network';
}

/** Linux server sign-in (the desktop app has none). */
export function SignIn({ auth, onDone }: { auth: AppConfig['auth']; onDone: () => void }) {
  const { t } = useT();
  const configured = auth === 'password';
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<SignInProblem | null>(configured ? null : 'unset');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    try {
      await host.signIn(password);
      onDone();
    } catch (err) {
      setProblem(signInProblem(err));
      setBusy(false);
    }
  };

  return (
    <main className="flex h-full items-center justify-center bg-bg-subtle">
      <form onSubmit={submit} className="flex w-[340px] flex-col gap-block rounded-card border border-border-default bg-bg-default p-section">
        <h1 className="text-heading-1 font-semibold">{t('app.signIn.title')}</h1>
        <Field label={t('app.signIn.password')} error={problem ? t(MESSAGE[problem]) : undefined}>
          <Input type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} disabled={!configured} />
        </Field>
        <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!password || !configured}>
          {t('app.signIn.submit')}
        </Button>
      </form>
    </main>
  );
}
