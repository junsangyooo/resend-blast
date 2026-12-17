import { raiseAlert, resolveAlert } from './alerts';
import { notifyWith, type Notified, type NotifyInput, type NotifyOptions } from './notify-push';

export type { Notified, NotifyInput, NotifyOptions } from './notify-push';

/** Record an in-app notification and push it to Telegram/Discord when that kind is on. */
export function notify(env: Env, input: NotifyInput, opts: NotifyOptions = {}): Promise<Notified> {
  return notifyWith({ raiseAlert, resolveAlert }, env, input, opts);
}
