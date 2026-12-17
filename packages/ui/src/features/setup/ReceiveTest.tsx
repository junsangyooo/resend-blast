import { useCallback, useEffect, useRef, useState } from 'react';
import { Mail } from 'lucide-react';
import type { ReceiveTest as Test } from '@email-blast/api';
import { Button, ErrorState, Skeleton, Spinner } from '../../components/ui';
import { host, openExternal } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';
import { CodeValue, CopyButton, StatusLine } from '../settings/parts';

const POLL_MS = 3000;

/** A test that belongs to this domain and can still be used (a saved one from before is reused). */
export const testFor = (t: Test | null, domain: string): t is Test => !!t && t.address.toLowerCase().endsWith(`@${domain.toLowerCase()}`);

export function mailtoLink(address: string, subject: string): string {
  return `mailto:${address}?subject=${encodeURIComponent(subject)}`;
}

/**
 * Receive test: a fresh address on the domain, a mailto link that opens the person's own mail app, and polling
 * until the Worker has the message. `onArrived` fires once. `fresh`: never reuse a saved test (a domain added
 * again must not show the old arrival).
 */
export function ReceiveTest({ zoneId, domain, onArrived, fresh = false }: { zoneId: string; domain: string; onArrived: () => void; fresh?: boolean }) {
  const { t } = useT();
  const [test, setTest] = useState<Test | null>(null);
  const [startError, setStartError] = useState<unknown>(null);
  const [pollError, setPollError] = useState<unknown>(null);
  const [starting, setStarting] = useState(false);

  const start = useCallback(
    async (fresh: boolean) => {
      setStarting(true);
      setStartError(null);
      try {
        const saved = fresh ? null : await host.receiveTest();
        setTest(testFor(saved, domain) ? saved : await host.startReceiveTest(zoneId));
      } catch (e) {
        setStartError(e);
      } finally {
        setStarting(false);
      }
    },
    [zoneId, domain],
  );

  useEffect(() => {
    void start(fresh);
    // Once per mount: `fresh` is fixed for a dialog.
  }, [start]);

  const arrived = test?.arrived === true;
  useEffect(() => {
    if (!test || arrived) return;
    let stop = false;
    const tick = async () => {
      try {
        const next = await host.receiveTest();
        if (stop) return;
        setPollError(null);
        if (next && next.address === test.address) setTest(next);
      } catch (e) {
        if (!stop) setPollError(e);
      }
    };
    const h = setInterval(() => void tick(), POLL_MS);
    return () => {
      stop = true;
      clearInterval(h);
    };
  }, [test, arrived]);

  const onArrivedRef = useRef(onArrived);
  onArrivedRef.current = onArrived;
  useEffect(() => {
    if (arrived) onArrivedRef.current();
  }, [arrived]);

  if (!test) {
    if (startError) return <ErrorState title={t('setup.test.startFailed')} error={startError} onRetry={() => void start(false)} />;
    return (
      <div className="flex flex-col gap-inline" aria-busy="true">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-block">
      <div className="flex flex-col gap-inline">
        <span className="text-label font-medium">{t('setup.test.address')}</span>
        <div className="flex items-center gap-inline">
          <CodeValue className="flex-1 text-body-sm">{test.address}</CodeValue>
          <CopyButton text={test.address} label={t('setup.test.copy')} size="md" />
        </div>
      </div>
      {arrived ? (
        <StatusLine tone="success">{t('setup.test.arrived', { address: test.address })}</StatusLine>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-inline">
            <Button icon={Mail} onClick={() => openExternal(mailtoLink(test.address, t('setup.test.subject')))}>
              {t('setup.test.open')}
            </Button>
            <Button onClick={() => void start(true)} loading={starting}>
              {t('setup.test.newAddress')}
            </Button>
          </div>
          <span role="status" className="flex items-center gap-inline text-body-sm text-text-muted">
            <Spinner />
            {t('setup.test.waiting')}
          </span>
          <span className="text-caption text-text-muted">{t('setup.test.notArrived')}</span>
          {pollError ? (
            <StatusLine tone="warning">
              {t('setup.test.pollFailed')} · {t(errorKey(pollError))}
            </StatusLine>
          ) : null}
          {startError ? (
            <StatusLine tone="error">
              {t('setup.test.startFailed')} · {t(errorKey(startError))}
            </StatusLine>
          ) : null}
        </>
      )}
    </div>
  );
}
