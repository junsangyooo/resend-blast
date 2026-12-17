import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import type { Connections, Settings, SettingsPatch } from '@email-blast/api';
import { api } from '../../lib/api';
import { useQuery, type Query } from '../../lib/query';

interface SettingsData {
  settings: Query<Settings>;
  /** PATCH /settings; the answer (with the Worker's clamps) replaces the loaded settings. */
  patch: (p: SettingsPatch) => Promise<Settings>;
  connections: Query<Connections>;
}

const Ctx = createContext<SettingsData | null>(null);

/**
 * Settings and connection state for every section (and the optional setup steps). Inside the app the mail
 * screens' settings query is passed in, so a save here also reaches the mail screens; setup loads its own,
 * once its Worker exists (`off` until then: nothing is loaded and `data` stays unknown).
 */
export function SettingsProvider({ shared, off = false, children }: { shared?: Query<Settings>; off?: boolean; children: ReactNode }) {
  const own = useQuery(shared || off ? null : () => api.settings(), [off]);
  const settings = shared ?? own;
  const connections = useQuery(off ? null : () => api.connections(), [off]);
  const { set } = settings;
  const patch = useCallback(
    async (p: SettingsPatch) => {
      const next = await api.patchSettings(p);
      set(() => next);
      return next;
    },
    [set],
  );
  const value = useMemo(() => ({ settings, patch, connections }), [settings, patch, connections]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSettingsData(): SettingsData {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSettingsData outside SettingsProvider');
  return v;
}

/** After a host connection call: the host also writes Worker settings, so both are read again. */
export function useReloadAfterConnect(): () => void {
  const { settings, connections } = useSettingsData();
  const { retry: reloadSettings } = settings;
  const { retry: reloadConnections } = connections;
  return useCallback(() => {
    reloadSettings();
    reloadConnections();
  }, [reloadSettings, reloadConnections]);
}
