/**
 * Every copy module, merged once. A new feature adds its `copy.ts` here and to the module list in i18n.test.ts;
 * key namespaces keep them apart (the test fails on a duplicate key, a missing translation, mismatched placeholders
 * or a module left out of its list).
 */
import type { Lang } from './define';
import * as common from './common';
import * as alerts from './alerts';
import * as app from '../../app/copy';
import * as mail from '../../features/mail/copy';
import * as compose from '../../features/compose/copy';
import * as emails from '../../features/emails/copy';
import * as bulk from '../../features/bulk/copy';
import * as history from '../../features/history/copy';
import * as lists from '../../features/lists/copy';
import * as notifications from '../../features/notifications/copy';
import * as ai from '../../features/ai/copy';
import * as settings from '../../features/settings/copy';
import * as setup from '../../features/setup/copy';

const ko = {
  ...common.ko,
  ...alerts.ko,
  ...app.ko,
  ...mail.ko,
  ...compose.ko,
  ...emails.ko,
  ...bulk.ko,
  ...history.ko,
  ...lists.ko,
  ...notifications.ko,
  ...ai.ko,
  ...settings.ko,
  ...setup.ko,
};

export type Key = keyof typeof ko;

const en: Record<Key, string> = {
  ...common.en,
  ...alerts.en,
  ...app.en,
  ...mail.en,
  ...compose.en,
  ...emails.en,
  ...bulk.en,
  ...history.en,
  ...lists.en,
  ...notifications.en,
  ...ai.en,
  ...settings.en,
  ...setup.en,
};

export const DICT: Record<Lang, Record<Key, string>> = { ko, en };

export function isKey(k: string): k is Key {
  return Object.hasOwn(ko, k);
}
