import type { KeyboardEvent, ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { cx } from './cx';

export interface Column<R> {
  key: string;
  header: ReactNode;
  cell: (row: R) => ReactNode;
  sortable?: boolean;
  align?: 'start' | 'end';
  /** CSS width ('120px', '30%'). */
  width?: string;
}

export interface Sort {
  key: string;
  dir: 'asc' | 'desc';
}

export interface TableProps<R> {
  /** Accessible name. */
  label: string;
  columns: Column<R>[];
  rows: R[];
  rowKey: (row: R) => string;
  /** Sorting is the caller's: the table only shows the state and reports clicks. */
  sort?: Sort;
  onSortChange?: (sort: Sort) => void;
  /** Rows become focusable; Enter or click opens. */
  onRowClick?: (row: R) => void;
  selectedKey?: string | null;
  className?: string;
}

export function Table<R>({ label, columns, rows, rowKey, sort, onSortChange, onRowClick, selectedKey, className }: TableProps<R>) {
  const toggle = (key: string) => onSortChange?.({ key, dir: sort?.key === key && sort.dir === 'asc' ? 'desc' : 'asc' });
  const onRowKey = (e: KeyboardEvent, row: R) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onRowClick?.(row);
    }
  };
  return (
    <table aria-label={label} className={cx('w-full border-collapse text-body-sm', className)}>
      <thead>
        <tr className="border-b border-border-default">
          {columns.map((c) => {
            const active = sort?.key === c.key;
            const SortIcon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
            return (
              <th
                key={c.key}
                scope="col"
                style={c.width ? { width: c.width } : undefined}
                aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                className={cx('h-9 px-control text-caption font-medium text-text-muted', c.align === 'end' ? 'text-right' : 'text-left')}
              >
                {c.sortable && onSortChange ? (
                  <button type="button" onClick={() => toggle(c.key)} className={cx('inline-flex items-center gap-tight rounded-control hover:text-text-primary', active && 'text-text-primary')}>
                    {c.header}
                    <SortIcon size={12} strokeWidth={1.75} aria-hidden />
                  </button>
                ) : (
                  c.header
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const key = rowKey(row);
          return (
            <tr
              key={key}
              tabIndex={onRowClick ? 0 : undefined}
              aria-selected={selectedKey != null ? key === selectedKey : undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              onKeyDown={onRowClick ? (e) => onRowKey(e, row) : undefined}
              className={cx('border-b border-border-default', onRowClick && 'cursor-pointer hover:bg-bg-subtle', key === selectedKey && 'bg-bg-selected')}
            >
              {columns.map((c) => (
                <td key={c.key} className={cx('h-11 px-control', c.align === 'end' && 'text-right')}>
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
