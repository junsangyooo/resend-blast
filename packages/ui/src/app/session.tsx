import { createContext, useContext } from 'react';
import type { AppConfig } from '@email-blast/api';

export interface Session {
  config: AppConfig;
  /** Re-read /app-config (after setup finishes, sign-in or sign-out). */
  reload: () => void;
}

export const SessionCtx = createContext<Session | null>(null);

/** The host's /app-config for screens that depend on mode or setup state. */
export function useSession(): Session {
  const s = useContext(SessionCtx);
  if (!s) throw new Error('useSession outside Boot');
  return s;
}
