/**
 * First-run setup (/host/setup/*): token check, provisioning stream, existing routing rules, receive test.
 * Every Cloudflare call uses the token stored by POST /token; nothing secret is sent back to the screen.
 */
import { Hono } from 'hono';
import { randomBytes } from 'node:crypto';
import type {
  ApplyRulesResult,
  CatchAllView,
  MissingPermission,
  Ok,
  ProvisionInput,
  ReceiveTest,
  RoutingRule,
  RoutingRules,
  RuleDecision,
  SetupState,
  TokenCheck,
  TokenCheckInput,
  ZoneInfo,
} from '@email-blast/api';
import {
  createDestination,
  deleteRule,
  getCatchAll,
  isCloudflareError,
  listDestinations,
  listRules,
  listSecrets,
  listZones,
  looksLikeToken,
  permission,
  probePermissions,
  r2DashboardUrl,
  sendsToWorker,
  verifyToken,
  type Account as CfAccount,
  type RoutingRuleRecord,
  type Zone,
} from '@email-blast/cloudflare';
import type { HostEnv } from '../deps.ts';
import { HostError, ndjson, notConfigured, readBody, readJsonState } from '../http.ts';
import { randomSecret, SECRET, STATE } from '../keys.ts';
import { names } from '../setup/bundle.ts';
import { noteTokenAnswer, requireWorker, workerConnection } from '../worker.ts';
import { account, accountZone, auditRow, cloudflareFor, dbBatch, dbSelect, now, type Account } from '../setup/cloudflare.ts';
import { deviceName, deviceTokenRow, provision } from '../setup/provision.ts';
import { inspectZone, inspectZones, zoneInfo } from '../setup/zones.ts';
import { forwardsOf, readRouting, routingWrite, type DomainRouting } from '../setup/routing-store.ts';
import { isDomain, isEmail, isId, isTimezone } from '../setup/validate.ts';

export const setupRoutes = new Hono<HostEnv>();

// ── Saved progress ──────────────────────────────────────────────────────

setupRoutes.get('/state', async (c) => {
  const s = await readJsonState<SetupState>(c.get('deps').state, STATE.setup);
  return c.json(s ? { ...s, provisioned: s.provisioned ?? [] } : null);
});

setupRoutes.put('/state', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<SetupState>>(c.req);
  const nullable = (v: unknown, ok: (x: string) => boolean) => v === null || (typeof v === 'string' && ok(v));
  if (
    !Number.isInteger(b.step) || (b.step as number) < 1 || (b.step as number) > 20 ||
    !nullable(b.domain, isDomain) || !nullable(b.accountId, isId) || !nullable(b.zoneId, isId) ||
    !Array.isArray(b.completed) || b.completed.some((n) => !Number.isInteger(n) || n < 1 || n > 20)
  ) {
    throw new HostError('invalid', 'SetupState: step, domain, accountId, zoneId, completed', 400);
  }
  const prev = await readJsonState<SetupState>(deps.state, STATE.setup);
  // `provisioned` and `skipReceiving` belong to the host: a screen saving its step never rewrites them.
  const next: SetupState = {
    step: b.step!,
    domain: b.domain ?? null,
    accountId: b.accountId ?? null,
    zoneId: b.zoneId ?? null,
    completed: [...new Set(b.completed)],
    provisioned: prev?.provisioned ?? [],
    ...(prev?.skipReceiving ? { skipReceiving: true } : {}),
  };
  await deps.state.set(STATE.setup, JSON.stringify(next));
  return c.json<Ok>({ ok: true });
});

// ── Token ───────────────────────────────────────────────────────────────

function check(partial: Partial<TokenCheck>): TokenCheck {
  return { ok: false, problem: null, tokenKind: null, missing: [], accounts: [], accountId: null, zoneId: null, zones: [], r2Enabled: null, r2Url: null, ...partial };
}

/** Map a Cloudflare failure during the token check to its fixed problem (or rethrow what is not one). */
function tokenProblem(e: unknown, partial: Partial<TokenCheck>, missingOnDenied: MissingPermission | null): TokenCheck {
  if (isCloudflareError(e, 'wrong_token_type') || isCloudflareError(e, 'unauthorized')) return check({ ...partial, problem: 'token_invalid' });
  if ((isCloudflareError(e, 'forbidden')) && missingOnDenied) return check({ ...partial, problem: 'cf_permission', missing: [missingOnDenied] });
  if (isCloudflareError(e, 'throttled')) return check({ ...partial, problem: 'cf_throttled' });
  if (isCloudflareError(e, 'network') || isCloudflareError(e, 'server')) return check({ ...partial, problem: 'network' });
  throw e;
}

setupRoutes.post('/token', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<TokenCheckInput>>(c.req);
  const token = typeof b.token === 'string' ? b.token.trim() : '';
  const domain = typeof b.domain === 'string' && b.domain.trim() ? b.domain.trim().toLowerCase().replace(/\.$/, '') : null;
  if (domain && !isDomain(domain)) throw new HostError('invalid', 'domain', 400);
  if (b.accountId != null && (typeof b.accountId !== 'string' || !isId(b.accountId))) throw new HostError('invalid', 'accountId', 400);
  if (!looksLikeToken(token)) return c.json(check({ problem: 'token_format' }));

  const cf = cloudflareFor(deps, token);
  let verified;
  try {
    verified = await verifyToken(cf, token);
  } catch (e) {
    return c.json(tokenProblem(e, {}, permission('Account Settings')));
  }
  const accounts = verified.accounts.map((a: CfAccount) => ({ id: a.id, name: a.name }));
  const base: Partial<TokenCheck> = { tokenKind: verified.kind, accounts };
  if (!accounts.length) return c.json(check({ ...base, problem: 'token_invalid' }));

  // Once a Worker is connected, its database, files and Worker live in one account: a token must reach it.
  const pinned = (await workerConnection(deps)) ? await deps.state.get(STATE.accountId) : null;
  if (pinned && !accounts.some((a) => a.id === pinned)) return c.json(check({ ...base, problem: 'other_account' }));

  // Which account: the connected one, the one picked, else the one holding the setup domain, else the only one.
  let accountId: string | null = pinned ?? (b.accountId && accounts.some((a) => a.id === b.accountId) ? b.accountId : null);
  let setupZone: Zone | null = null;
  try {
    if (domain) {
      setupZone = (await listZones(cf, { name: domain, accountId: accountId ?? undefined }))[0] ?? null;
      if (setupZone && !accountId) accountId = setupZone.accountId;
      if (!setupZone) {
        // www.example.com or mail.example.com: name the zone it belongs to (setup takes a zone's apex only).
        const apex = (await listZones(cf, { accountId: accountId ?? undefined })).find((z) => domain.endsWith(`.${z.name}`));
        if (apex) {
          const { script } = await names(deps);
          const insp = await inspectZone(cf, apex, script);
          return c.json(check({ ...base, accountId: accountId ?? apex.accountId, problem: 'not_apex', zones: [zoneInfo(apex, insp, insp.ours)] }));
        }
      }
    }
    if (!accountId && accounts.length === 1) accountId = accounts[0].id;
    if (!accountId) return c.json(check({ ...base, problem: domain ? 'zone_missing' : 'account_choice' }));
    base.accountId = accountId;
    if (domain && !setupZone) return c.json(check({ ...base, problem: 'zone_missing' }));
    base.zoneId = setupZone?.id ?? null;

    const zones = await listZones(cf, { accountId });
    const { script } = await names(deps);
    const inspections = await inspectZones(cf, zones, script);
    const zoneInfos: ZoneInfo[] = zones.map((z, i) => zoneInfo(z, inspections[i], inspections[i].ours));
    const probes = await probePermissions(cf, accountId, setupZone ? { id: setupZone.id, name: setupZone.name } : null);
    const result = check({
      ...base,
      zones: zoneInfos,
      missing: probes.missing,
      r2Enabled: probes.r2Enabled,
      r2Url: probes.r2Enabled === false ? r2DashboardUrl(accountId) : null,
    });
    // Only what receiving needs blocks the check; Email Sending and Email Routing Addresses are a warning,
    // checked again where they are used (Cloudflare sending, copies to verified addresses).
    result.problem = probes.missing.some((p) => p.use === 'receiving') ? 'cf_permission' : null;
    if (!result.problem && pinned && !(await seesScript(cf, accountId, script))) result.problem = 'other_account';
    result.ok = result.problem === null;
    if (result.ok) {
      // A different account means a different database: forget the remembered id.
      if (accountId !== (await deps.state.get(STATE.accountId))) await deps.state.delete(STATE.databaseId);
      await deps.secrets.set(SECRET.cloudflareToken, token);
      await deps.state.set(STATE.accountId, accountId);
      // Wizard progress only while setup is under way: a token replaced later in Settings starts no wizard.
      const prev = await readJsonState<SetupState>(deps.state, STATE.setup);
      if (prev || !(await workerConnection(deps))) {
        const next: SetupState = { step: prev?.step ?? 2, completed: prev?.completed ?? [], provisioned: prev?.provisioned ?? [], domain: domain ?? prev?.domain ?? null, accountId, zoneId: setupZone?.id ?? prev?.zoneId ?? null };
        await deps.state.set(STATE.setup, JSON.stringify(next));
      }
    }
    return c.json(result);
  } catch (e) {
    return c.json(tokenProblem(e, base, permission('Zone')));
  }
});

/** The connected Worker is visible to this token (a narrower or different token cannot see it). */
async function seesScript(cf: Parameters<typeof listSecrets>[0], accountId: string, script: string): Promise<boolean> {
  try {
    await listSecrets(cf, accountId, script);
    return true;
  } catch (e) {
    // 404 (Cloudflare answers 10007 "script not found"), or no access to it.
    if (isCloudflareError(e) && (e.status === 404 || e.kind === 'forbidden' || e.kind === 'unauthorized')) return false;
    throw e;
  }
}

// ── Provisioning ────────────────────────────────────────────────────────

setupRoutes.post('/provision', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<ProvisionInput>>(c.req);
  const acct = await account(deps);
  if (b.accountId !== acct.accountId) throw new HostError('invalid', 'accountId is not the connected account', 400);
  if (typeof b.workspaceName !== 'string' || b.workspaceName.trim().length > 100) throw new HostError('invalid', 'workspaceName', 400);
  if (b.language !== 'ko' && b.language !== 'en') throw new HostError('invalid', 'language', 400);
  if (typeof b.timezone !== 'string' || !isTimezone(b.timezone)) throw new HostError('invalid', 'timezone', 400);
  if (b.skipReceiving !== undefined && typeof b.skipReceiving !== 'boolean') throw new HostError('invalid', 'skipReceiving', 400);
  if (b.catchAllCopy !== undefined && typeof b.catchAllCopy !== 'boolean') throw new HostError('invalid', 'catchAllCopy', 400);
  const zone = await accountZone(acct, String(b.zoneId ?? ''));
  return ndjson(
    provision(deps, acct, {
      kind: 'setup',
      zone,
      workspace: { name: b.workspaceName.trim(), language: b.language, timezone: b.timezone },
      skipReceiving: b.skipReceiving === true,
      sending: false,
      catchAllCopy: b.catchAllCopy !== false,
      resendStatus: null,
    }),
  );
});

// ── Existing routing rules ──────────────────────────────────────────────

function actionOf(r: Pick<RoutingRuleRecord, 'actions'>): { action: RoutingRule['action']; destinations: string[] } {
  const a = r.actions[0] ?? { type: 'drop' as const };
  return { action: a.type, destinations: a.value ?? [] };
}

function literal(r: RoutingRuleRecord): string | null {
  return r.matchers.find((m) => m.type === 'literal' && m.field === 'to')?.value?.toLowerCase() ?? null;
}

/** What the app stored for a connected domain; `connected: false` before its row (or the database) exists. */
async function storedRouting(deps: Parameters<typeof dbSelect>[0], acct: Account, zone: Zone): Promise<{ connected: boolean; prev: RoutingRuleRecord | null; routing: DomainRouting | null }> {
  let row: { domain: string; prev_catch_all: string | null } | undefined;
  try {
    [row] = await dbSelect<{ domain: string; prev_catch_all: string | null }>(deps, acct, 'SELECT domain, prev_catch_all FROM domains WHERE domain = ? OR zone_id = ? LIMIT 1', [zone.name, zone.id]);
  } catch (e) {
    // Setup step 3 before the database exists: nothing stored yet.
    if (e instanceof HostError && e.code === 'not_configured') return { connected: false, prev: null, routing: null };
    throw e;
  }
  if (!row) return { connected: false, prev: null, routing: null };
  let prev: RoutingRuleRecord | null = null;
  try {
    prev = row.prev_catch_all ? (JSON.parse(row.prev_catch_all) as RoutingRuleRecord) : null;
  } catch {
    throw new HostError('internal', 'Stored catch-all is not JSON', 500);
  }
  return { connected: true, prev, routing: await readRouting(deps, acct, row.domain) };
}

/** Named rules that still send mail elsewhere (rules already pointing at this Worker are left out). */
async function foreignRules(acct: Account, zone: Zone, script: string): Promise<{ record: RoutingRuleRecord; view: RoutingRule }[]> {
  const rules = await listRules(acct.cf, zone.id);
  return rules
    .filter((r) => literal(r) && !sendsToWorker(r, script))
    .map((r) => ({ record: r, view: { id: r.id, address: literal(r)!, ...actionOf(r), enabled: r.enabled } }));
}

const catchAllView = (r: RoutingRuleRecord, script: string): CatchAllView => ({ ...actionOf(r), enabled: r.enabled, ours: r.actions.some((a) => a.type === 'worker' && (a.value ?? []).includes(script)) });

/**
 * The zone's rules and catch-all. Connected: the catch-all stored before the app took it and its copy. Not yet
 * (setup step 3, the add dialog): the catch-all the app is about to replace, so the copy is chosen before.
 */
setupRoutes.get('/rules', async (c) => {
  const deps = c.get('deps');
  const acct = await account(deps);
  const zone = await accountZone(acct, c.req.query('zoneId') ?? '');
  const { script } = await names(deps);
  const [rules, stored] = await Promise.all([foreignRules(acct, zone, script), storedRouting(deps, acct, zone)]);
  if (stored.connected) {
    return c.json<RoutingRules>({
      rules: rules.map((r) => r.view),
      previousCatchAll: stored.prev ? catchAllView(stored.prev, script) : null,
      catchAllCopy: stored.routing?.copyTo ?? [],
    });
  }
  const current = await getCatchAll(acct.cf, zone.id);
  const view = catchAllView(current, script);
  return c.json<RoutingRules>({ rules: rules.map((r) => r.view), previousCatchAll: view.ours ? null : view, catchAllCopy: null });
});

const denied = (e: unknown) => isCloudflareError(e, 'forbidden') || isCloudflareError(e, 'unauthorized');

setupRoutes.post('/rules', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<{ zoneId?: unknown; decisions?: unknown }>(c.req);
  if (!Array.isArray(b.decisions) || b.decisions.length > 200) throw new HostError('invalid', 'decisions', 400);
  const decisions = b.decisions as RuleDecision[];
  for (const d of decisions) {
    if (!d || typeof d.ruleId !== 'string' || !['keep', 'move', 'move_copy'].includes(d.action)) throw new HostError('invalid', 'decision', 400);
  }
  const acct = await account(deps);
  const zone = await accountZone(acct, String(b.zoneId ?? ''));
  const { script } = await names(deps);
  const [rules, stored] = await Promise.all([foreignRules(acct, zone, script), storedRouting(deps, acct, zone)]);
  if (!stored.connected) throw new HostError('conflict', `${zone.name} is not connected yet`, 409);
  const byId = new Map(rules.map((r) => [r.record.id, r]));
  const routing: DomainRouting = { copyTo: stored.routing?.copyTo ?? [], moved: stored.routing?.moved ?? [] };

  // Validate everything before changing anything. A rule that is gone was moved by an earlier try (or removed
  // by hand): nothing left to do for it, so a retry after a partial apply goes on with the rest.
  const copies = new Set<string>();
  const moves: { record: RoutingRuleRecord; address: string; forward: string[] }[] = [];
  for (const d of decisions) {
    if (d.ruleId === 'catch_all') {
      if (d.action === 'move_copy') {
        const to = forwardsOf(stored.prev);
        if (!to.length) throw new HostError('invalid', 'The previous catch-all forwarded nowhere', 400);
        routing.copyTo = to;
      } else {
        routing.copyTo = [];
      }
      continue;
    }
    const r = byId.get(d.ruleId);
    if (!r) continue;
    if (d.action === 'keep') {
      // Kept after all: it must not be "put back" again on removal.
      routing.moved = routing.moved.filter((m) => m.id !== d.ruleId);
      continue;
    }
    if (!isEmail(r.view.address)) throw new HostError('invalid', `Rule address ${r.view.address}`, 400);
    if (d.action === 'move_copy') {
      if (r.view.action !== 'forward' || !r.view.destinations.length) throw new HostError('invalid', `Rule ${d.ruleId} forwards nowhere`, 400);
      r.view.destinations.forEach((x) => copies.add(x.toLowerCase()));
    }
    moves.push({ record: r.record, address: r.view.address, forward: d.action === 'move_copy' ? r.view.destinations.map((x) => x.toLowerCase()) : [] });
  }
  if (copies.size) {
    let known;
    try {
      known = await listDestinations(acct.cf, acct.accountId);
    } catch (e) {
      if (denied(e)) throw new HostError('upstream', 'Cloudflare: the token lacks Email Routing Addresses (needed for copies)', 502, 'cf_permission');
      throw e;
    }
    const unverified = [...copies].filter((x) => !known.some((k) => k.email === x && k.verified));
    if (unverified.length) {
      // Cloudflare mails each new destination a verification link; the person confirms, then applies again.
      for (const x of unverified) if (!known.some((k) => k.email === x)) await createDestination(acct.cf, acct.accountId, x);
      return c.json<ApplyRulesResult>({ applied: false, unverified });
    }
  }

  // The database first, in one batch: the address rows, the copy, and each moved rule as Cloudflare had it
  // (put back when the domain is removed). Then the rules go, one by one; a stop in between leaves the rule
  // winning and the next try finishes it.
  const at = now(deps);
  routing.moved = [...routing.moved.filter((m) => !moves.some((x) => x.record.id === m.id)), ...moves.map((m) => m.record)];
  await dbBatch(deps, acct, [
    ...moves.flatMap((m) => [
      {
        sql: `INSERT INTO addresses (address, domain, local_part, forward_to, created_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(address) DO UPDATE SET forward_to = excluded.forward_to`,
        params: [m.address, m.address.split('@')[1], m.address.split('@')[0], JSON.stringify(m.forward), at.toISOString()],
      },
      auditRow('routing.move', m.address, { ruleId: m.record.id, copyTo: m.forward }, at),
    ]),
    routingWrite(zone.name, routing, at),
    ...(decisions.some((d) => d.ruleId === 'catch_all') ? [auditRow('routing.catch_all', zone.name, { copyTo: routing.copyTo }, at)] : []),
  ]);
  for (const m of moves) await deleteRule(acct.cf, zone.id, m.record.id);
  return c.json<ApplyRulesResult>({ applied: true, unverified: [] });
});

// ── Receive test ────────────────────────────────────────────────────────

setupRoutes.post('/receive-test', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<{ zoneId?: unknown }>(c.req);
  const acct = await account(deps);
  const zone = await accountZone(acct, String(b.zoneId ?? ''));
  const test: ReceiveTest = {
    address: `test-${randomBytes(4).toString('hex')}@${zone.name}`,
    startedAt: now(deps).toISOString(),
    arrived: false,
    messageId: null,
  };
  await deps.state.set(STATE.receiveTest, JSON.stringify(test));
  return c.json(test);
});

/** Polls the Worker for a message to the test address (the screen offers a mailto link meanwhile). */
setupRoutes.get('/receive-test', async (c) => {
  const deps = c.get('deps');
  const test = await readJsonState<ReceiveTest>(deps.state, STATE.receiveTest);
  if (!test || test.arrived) return c.json(test);
  const client = await requireWorker(deps);
  const page = await client.listMessages({ address: test.address, limit: 1 });
  const hit = page.items[0];
  if (!hit) return c.json(test);
  const next: ReceiveTest = { ...test, arrived: true, messageId: hit.id };
  await deps.state.set(STATE.receiveTest, JSON.stringify(next));
  return c.json(next);
});

/**
 * "Reconnect" after this device was revoked from another one (AppConfig.deviceRevoked): a new token and its own
 * device row through the D1 REST API (the Worker refuses the old token, so it cannot be asked). The revoked row
 * stays revoked. A server with WORKER_TOKEN in its environment cannot: that token is changed there.
 */
setupRoutes.post('/device', async (c) => {
  const deps = c.get('deps');
  if (deps.worker) throw notConfigured('This server takes its Worker token from WORKER_TOKEN: replace it there');
  if (!(await workerConnection(deps))) throw notConfigured('Setup is not finished');
  const acct = await account(deps);
  const token = randomSecret(32);
  const at = now(deps);
  await dbBatch(deps, acct, [deviceTokenRow(deps, token, at), auditRow('device.reconnect', deviceName(deps), {}, at)]);
  await deps.secrets.set(SECRET.workerToken, token);
  await noteTokenAnswer(deps, 200, token);
  return c.json<Ok>({ ok: true });
});

setupRoutes.post('/finish', async (c) => {
  const deps = c.get('deps');
  const [url, token] = await Promise.all([deps.state.get(STATE.workerUrl), deps.secrets.get(SECRET.workerToken)]);
  if (!url || !token) throw new HostError('conflict', 'Provisioning has not finished', 409);
  await deps.state.delete(STATE.setup);
  await deps.state.delete(STATE.receiveTest);
  return c.json<Ok>({ ok: true });
});
