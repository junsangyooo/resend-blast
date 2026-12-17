import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { Dialog, Field, Input, Menu, Popover, RadioCards, Switch, Table, Tabs, ToastProvider, useToast, Button, IconButton, radioTarget } from '.';
import { Plus } from 'lucide-react';
import { click, flush, key, render } from '../../test/render';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Field', () => {
  it('wires label, description and invalid state into the control', async () => {
    const { host } = await render(
      <Field label="Name" hint="Shown to recipients" error="Required">
        <Input />
      </Field>,
    );
    const input = host.querySelector('input')!;
    const label = host.querySelector('label')!;
    expect(label.htmlFor).toBe(input.id);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const note = document.getElementById(input.getAttribute('aria-describedby')!)!;
    expect(note.textContent).toBe('Required');
  });
});

describe('Dialog', () => {
  function Harness({ onClose }: { onClose: () => void }) {
    const [open, setOpen] = useState(true);
    return (
      <Dialog
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        title="Delete list"
        footer={<Button>Cancel</Button>}
      >
        <input aria-label="first" />
      </Dialog>
    );
  }

  it('opens modal with a labelled title, focuses the first control and wraps Tab', async () => {
    const onClose = vi.fn();
    await render(<Harness onClose={onClose} />);
    const dlg = document.querySelector('dialog')!;
    expect(dlg.open).toBe(true);
    expect(document.getElementById(dlg.getAttribute('aria-labelledby')!)!.textContent).toBe('Delete list');
    const close = dlg.querySelector('button[aria-label="Close"], button[aria-label="닫기"]') as HTMLElement;
    expect(document.activeElement).toBe(close);
    const last = [...dlg.querySelectorAll('button')].at(-1)!;
    last.focus();
    await key(last, 'Tab');
    expect(document.activeElement).toBe(close);
    await key(close, 'Tab', { shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('closes on Escape (cancel) and on the scrim, not on clicks inside', async () => {
    const onClose = vi.fn();
    await render(<Harness onClose={onClose} />);
    const dlg = document.querySelector('dialog')!;
    await click(dlg.querySelector('input')!);
    expect(onClose).not.toHaveBeenCalled();
    await click(dlg);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape fires the native cancel, which closes it', async () => {
    const onClose = vi.fn();
    await render(<Harness onClose={onClose} />);
    const dlg = document.querySelector('dialog')!;
    await flush();
    dlg.dispatchEvent(new Event('cancel', { cancelable: true }));
    await flush();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('dialog')).toBeNull();
  });
});

describe('Menu', () => {
  it('opens from the keyboard, moves with arrows, selects and returns focus', async () => {
    const onRename = vi.fn();
    const { host } = await render(
      <Menu
        trigger={(p) => <IconButton icon={Plus} label="More" {...p} />}
        items={[
          { id: 'rename', label: 'Rename', onSelect: onRename },
          { id: 'off', label: 'Disabled', onSelect: () => undefined, disabled: true },
          { id: 'delete', label: 'Delete', onSelect: () => undefined, danger: true },
        ]}
      />,
    );
    const trigger = host.querySelector('button')!;
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await key(trigger, 'ArrowDown');
    const items = [...host.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(items[0]);
    await key(items[0], 'ArrowDown');
    expect(document.activeElement).toBe(items[2]); // skips the disabled item
    await key(items[2], 'ArrowDown');
    expect(document.activeElement).toBe(items[0]);
    await click(items[0]);
    expect(onRename).toHaveBeenCalled();
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('Escape closes and focuses the trigger', async () => {
    const { host } = await render(<Menu trigger={(p) => <Button {...p}>Open</Button>} items={[{ id: 'a', label: 'A', onSelect: () => undefined }]} />);
    const trigger = host.querySelector('button')!;
    await click(trigger);
    await key(host.querySelector('[role="menuitem"]')!, 'Escape');
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('Tabs', () => {
  it('roving focus with arrows and Home/End; the panel is labelled by the tab', async () => {
    function T() {
      const [v, setV] = useState<'a' | 'b' | 'c'>('a');
      return (
        <Tabs label="Sections" value={v} onChange={setV} items={[{ id: 'a', label: 'A' }, { id: 'b', label: 'B', badge: 3 }, { id: 'c', label: 'C' }]}>
          <p>panel {v}</p>
        </Tabs>
      );
    }
    const { host } = await render(<T />);
    const tabs = () => [...host.querySelectorAll('[role="tab"]')] as HTMLElement[];
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    tabs()[0].focus();
    await key(tabs()[0], 'ArrowRight');
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs()[1]);
    await key(tabs()[1], 'End');
    expect(host.querySelector('[role="tabpanel"]')!.textContent).toBe('panel c');
    await key(tabs()[2], 'ArrowRight');
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
    const panel = host.querySelector('[role="tabpanel"]')!;
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs()[0].id);
  });
});

describe('RadioCards', () => {
  function R({ initial = null as 'keep' | 'move' | 'copy' | null, busy = false }) {
    const [v, setV] = useState<'keep' | 'move' | 'copy' | null>(initial);
    return (
      <RadioCards
        label="What to do"
        value={v}
        onChange={setV}
        disabled={busy}
        items={[
          { value: 'keep', title: 'Keep', description: 'Line one\nLine two' },
          { value: 'move', title: 'Move' },
          { value: 'copy', title: 'Copy', disabled: true, note: 'Forwards nowhere' },
        ]}
      />
    );
  }
  const radios = (host: HTMLElement) => [...host.querySelectorAll('[role="radio"]')] as HTMLElement[];
  const checked = (host: HTMLElement) => radios(host).map((r) => r.getAttribute('aria-checked'));

  it('one tab stop on the checked card; arrows move and select, skipping the disabled card and wrapping', async () => {
    const { host } = await render(<R initial="keep" />);
    expect(host.querySelector('[role="radiogroup"]')!.getAttribute('aria-label')).toBe('What to do');
    expect(radios(host).map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    radios(host)[0].focus();
    await key(radios(host)[0], 'ArrowRight');
    expect(checked(host)).toEqual(['false', 'true', 'false']);
    expect(document.activeElement).toBe(radios(host)[1]);
    expect(radios(host).map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    // 'copy' is disabled: ArrowDown wraps to the first card.
    await key(radios(host)[1], 'ArrowDown');
    expect(checked(host)).toEqual(['true', 'false', 'false']);
    await key(radios(host)[0], 'ArrowUp');
    expect(document.activeElement).toBe(radios(host)[1]);
    await key(radios(host)[1], 'Home');
    expect(checked(host)[0]).toBe('true');
    // A click on the disabled card changes nothing; it says why.
    await click(radios(host)[2]);
    expect(checked(host)).toEqual(['true', 'false', 'false']);
    expect(radios(host)[2].getAttribute('aria-disabled')).toBe('true');
    expect(radios(host)[2].textContent).toContain('Forwards nowhere');
  });

  it('nothing chosen: the first choosable card is the tab stop; a busy group ignores keys', async () => {
    const { host } = await render(<R />);
    expect(radios(host).map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    expect(checked(host)).toEqual(['false', 'false', 'false']);
    const busy = await render(<R initial="move" busy />);
    await key(radios(busy.host)[1], 'ArrowRight');
    expect(checked(busy.host)).toEqual(['false', 'true', 'false']);
    expect(radioTarget([{ value: 'a', disabled: true }, { value: 'b' }], null, 'ArrowLeft')).toBe('b');
    expect(radioTarget([{ value: 'a' }], 'a', 'Tab')).toBeNull();
  });
});

describe('Switch', () => {
  it('is a labelled switch that reports the next state', async () => {
    const onChange = vi.fn();
    const { host } = await render(<Switch checked={false} onChange={onChange} label="Reply drafts" />);
    const sw = host.querySelector('[role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(sw.getAttribute('aria-labelledby')!)!.textContent).toBe('Reply drafts');
    await click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe('Table', () => {
  it('reports sort changes and opens rows by click or Enter', async () => {
    const onSort = vi.fn();
    const onRow = vi.fn();
    const rows = [{ id: '1', name: 'Alpha' }, { id: '2', name: 'Beta' }];
    const { host } = await render(
      <Table
        label="Lists"
        rows={rows}
        rowKey={(r) => r.id}
        columns={[{ key: 'name', header: 'Name', cell: (r) => r.name, sortable: true }]}
        sort={{ key: 'name', dir: 'asc' }}
        onSortChange={onSort}
        onRowClick={onRow}
      />,
    );
    expect(host.querySelector('th')!.getAttribute('aria-sort')).toBe('ascending');
    await click(host.querySelector('th button')!);
    expect(onSort).toHaveBeenCalledWith({ key: 'name', dir: 'desc' });
    const row = host.querySelectorAll('tbody tr')[1];
    await key(row, 'Enter');
    expect(onRow).toHaveBeenCalledWith(rows[1]);
  });
});

describe('Toast', () => {
  it('shows a message with an action and hides after its time', async () => {
    vi.useFakeTimers();
    const undo = vi.fn();
    function Fire() {
      const toast = useToast();
      return <Button onClick={() => toast({ message: 'Archived', action: { label: 'Undo', onClick: undo } })}>go</Button>;
    }
    const { host } = await render(
      <MemoryRouter>
        <ToastProvider>
          <Fire />
        </ToastProvider>
      </MemoryRouter>,
    );
    await click(host.querySelector('button')!);
    const status = host.querySelector('[role="status"]')!;
    expect(status.textContent).toContain('Archived');
    await click([...status.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!);
    expect(undo).toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')).toBeNull();
    await click(host.querySelector('button')!);
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(4100);
    await flush();
    expect(host.querySelector('[role="status"]')).toBeNull();
    vi.useRealTimers();
  });
});

describe('Popover', () => {
  const trigger = (p: object) => <button {...p}>Open</button>;
  it('anchors the panel with `relative`, unless the caller positions the root', async () => {
    const { host } = await render(
      <>
        <Popover label="Plain" trigger={trigger}>{() => null}</Popover>
        <Popover label="Placed" trigger={trigger} className="absolute right-0 bottom-0">{() => null}</Popover>
      </>,
    );
    const [plain, placed] = [...host.children] as HTMLElement[];
    expect(plain.className.split(' ')).toContain('relative');
    expect(placed.className.split(' ')).toEqual(['absolute', 'right-0', 'bottom-0']);
  });
});
