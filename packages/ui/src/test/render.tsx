import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Minimal DOM render for component tests (happy-dom). */
export async function render(ui: ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  let root: Root;
  await act(async () => {
    root = createRoot(host);
    root.render(ui);
  });
  return {
    host,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    unmount: () =>
      act(async () => {
        root.unmount();
        host.remove();
      }),
  };
}

export const flush = () => act(async () => {});

export function key(el: Element, k: string, init: KeyboardEventInit = {}) {
  return act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }));
  });
}

export function click(el: Element) {
  return act(async () => {
    (el as HTMLElement).click();
  });
}
