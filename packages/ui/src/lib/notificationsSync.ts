import { useEffect } from 'react';

const listeners = new Set<() => void>();

/** Notifications were marked read (or approvals decided): counts shown elsewhere (the sidebar badge) reload now. */
export function notificationsChanged(): void {
  listeners.forEach((fn) => fn());
}

/** Runs `reload` whenever notificationsChanged() is called. Pass a stable function (useQuery's retry). */
export function useNotificationsChanged(reload: () => void): void {
  useEffect(() => {
    listeners.add(reload);
    return () => {
      listeners.delete(reload);
    };
  }, [reload]);
}
