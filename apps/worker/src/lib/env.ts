import type { Scope } from '@email-blast/api';

/** Hono typing for every route: Worker bindings (worker-configuration.d.ts) + per-request values. */
export type AppEnv = {
  Bindings: Env;
  Variables: {
    /** 'app' (a device token), 'agent:<token id>' — written to audit_log (token names are not unique). */
    actor: string;
    scopes: Scope[];
    /** The api_tokens row that authenticated this request. */
    tokenId: string;
    /** That token's name (an agent's own name, or the device's): authors of agent drafts and outbox mail. */
    tokenName: string;
  };
};
