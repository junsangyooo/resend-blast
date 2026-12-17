import { cx } from './cx';

export interface MeterProps {
  /** Accessible name. */
  label: string;
  value: number;
  /** null = no known limit: an empty track. */
  max: number | null;
  /** limit (default): turns warning at 80 % and error when full. plain: always the accent (a scale, not a limit). */
  kind?: 'limit' | 'plain';
  className?: string;
}

/** Share of a limit, 0–1; null when the limit is unknown. A zero or negative limit counts as full. */
export function meterShare(value: number, max: number | null): number | null {
  if (max === null) return null;
  if (max <= 0) return 1;
  return Math.min(1, Math.max(0, value / max));
}

/** A thin horizontal bar for an amount against a limit (sending limits, AI budget) or a scale. */
export function Meter({ label, value, max, kind = 'limit', className }: MeterProps) {
  const share = meterShare(value, max);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max ?? undefined}
      aria-valuenow={value}
      className={cx('h-2 overflow-hidden rounded-pill bg-bg-sidebar', className)}
    >
      {share !== null ? (
        <div
          className={cx(
            'h-full rounded-pill',
            kind === 'plain' ? 'bg-accent-default' : share >= 1 ? 'bg-status-error' : share >= 0.8 ? 'bg-status-warning' : 'bg-accent-default',
          )}
          style={{ width: `${Math.max(share * 100, value > 0 ? 2 : 0)}%` }}
        />
      ) : null}
    </div>
  );
}
