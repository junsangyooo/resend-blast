import { Hono } from 'hono';
import type { AppEnv } from '../lib/env';
import { resendHook } from '../hooks/resend';
import { telegramHook } from '../hooks/telegram';
import { discordHook } from '../hooks/discord';

/** Provider callbacks. Each verifies its own signature or secret before reading the body. */
export const hookRoutes = new Hono<AppEnv>();
hookRoutes.route('/resend', resendHook);
hookRoutes.route('/telegram', telegramHook);
hookRoutes.route('/discord', discordHook);
