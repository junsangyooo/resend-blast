/** Route paths shared by every screen, so features link to each other without spelling URLs. */

export const MAIL_FOLDERS = ['inbox', 'sent', 'drafts', 'archive', 'trash'] as const;
export type MailFolder = (typeof MAIL_FOLDERS)[number];

/** `/settings/:section`, in menu order. */
export const SETTINGS_SECTIONS = [
  'workspace',
  'brand',
  'domains',
  'addresses',
  'sending',
  'signatures',
  'labels',
  'suppressions',
  'ai',
  'notifications',
  'agents',
  'devices',
  'account',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export function isMailFolder(s: string | undefined): s is MailFolder {
  return (MAIL_FOLDERS as readonly string[]).includes(s ?? '');
}

export function isSettingsSection(s: string | undefined): s is SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(s ?? '');
}

const withId = (base: string, id?: string) => (id ? `${base}/${encodeURIComponent(id)}` : base);

export const paths = {
  /** `search` is the filter query string (`?domain=…&address=…`), kept when moving between folders and messages. */
  mail: (folder: MailFolder = 'inbox', messageId?: string, search = '') => `${withId(`/mail/${folder}`, messageId)}${search}`,
  compose: () => '/compose',
  emails: (id?: string) => withId('/emails', id),
  bulk: () => '/bulk',
  history: (id?: string) => withId('/history', id),
  lists: (id?: string) => withId('/lists', id),
  notifications: () => '/notifications',
  ai: () => '/ai',
  settings: (section: SettingsSection = SETTINGS_SECTIONS[0]) => `/settings/${section}`,
  setup: () => '/setup',
};
