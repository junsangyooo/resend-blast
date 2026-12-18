/**
 * The host: the part that runs on the user's machine (desktop main process) or server (Linux).
 * It holds the Cloudflare token, the Worker token and AI keys, provisions Cloudflare, runs local CLIs,
 * and proxies /api/* to the Worker. Screens call it at /host/* on their own origin.
 */
import type { AiProvider, AiUsageReport, AiVia, CliId } from './ai.ts';
import type { Scope } from './common.ts';
import type { ApprovalForward, ApprovalOriginal } from './notify.ts';
import type { CfSendingState, ResendDomainState } from './settings.ts';

export interface AppConfig {
  mode: 'desktop' | 'server';
  version: string;
  /** Setup finished: a Worker is connected. */
  configured: boolean;
  /** Server only. */
  signedIn: boolean;
  auth: 'none' | 'password' | 'unset';
  /** Setup progress saved with "Save and finish later". */
  setupSaved: boolean;
  platform: 'darwin' | 'win32' | 'linux';
  /**
   * The Worker refused this device's token (revoked from another device, or replaced): every /api call fails
   * until "Reconnect" (POST /host/setup/device) gives the device a new token. Absent from older hosts.
   */
  deviceRevoked?: boolean;
}

// ── Setup ────────────────────────────────────────────────────────────────

/**
 * A Cloudflare API token permission, named as in the dashboard's token builder ("Workers Scripts"). `Edit` is the
 * template link's and the API's word; the builder shows it as "Write", and so does the app (setup.permission.edit).
 */
export interface CloudflarePermission {
  group: CloudflarePermissionGroup;
  level: 'Read' | 'Edit';
  scope: 'account' | 'zone';
  /**
   * What needs it. receiving = setup itself (the token check fails without it). sending = Cloudflare Email
   * Sending; forwarding = copies to verified addresses (routing rules moved with a copy). Without those two the
   * token check passes with a warning; the feature checks again when it is used.
   */
  use: 'receiving' | 'sending' | 'forwarding';
}

/** A permission the token lacks. */
export type MissingPermission = CloudflarePermission;

/**
 * Every permission the app's token uses. The setup screen lists them for the token builder; the host checks
 * each one with a cheap read call (a token with Read where Edit is needed passes the check and fails on the
 * first write, which the provisioning stream then reports as `cf_permission`). Only `use: 'receiving'` ones
 * are required to pass the check.
 */
const PERMISSIONS = [
  { group: 'Account Settings', level: 'Read', scope: 'account', use: 'receiving' },
  { group: 'Workers Scripts', level: 'Edit', scope: 'account', use: 'receiving' },
  { group: 'D1', level: 'Edit', scope: 'account', use: 'receiving' },
  { group: 'Workers R2 Storage', level: 'Edit', scope: 'account', use: 'receiving' },
  { group: 'Email Sending', level: 'Edit', scope: 'account', use: 'sending' },
  { group: 'Email Routing Addresses', level: 'Edit', scope: 'account', use: 'forwarding' },
  { group: 'Zone', level: 'Read', scope: 'zone', use: 'receiving' },
  { group: 'Zone Settings', level: 'Edit', scope: 'zone', use: 'receiving' },
  { group: 'Email Routing Rules', level: 'Edit', scope: 'zone', use: 'receiving' },
  // Edit: the Resend setup adds its records to the zone (setup/resend-dns.ts); receiving only reads.
  { group: 'DNS', level: 'Edit', scope: 'zone', use: 'receiving' },
] as const satisfies readonly (Omit<CloudflarePermission, 'group'> & { group: string })[];
export const CLOUDFLARE_PERMISSIONS: readonly CloudflarePermission[] = PERMISSIONS;
/** A permission group name from the list above: a typo in a consumer does not compile. */
export type CloudflarePermissionGroup = (typeof PERMISSIONS)[number]['group'];

export interface RoutingRule {
  id: string;
  /** The literal address the rule matches. */
  address: string;
  /** Where it goes today. */
  action: 'forward' | 'worker' | 'drop';
  destinations: string[];
  enabled: boolean;
}

/** The zone's catch-all ("everything else") rule. */
export interface CatchAllView {
  action: 'forward' | 'worker' | 'drop';
  destinations: string[];
  enabled: boolean;
  /** Already sends to this app's Worker. */
  ours: boolean;
}

export interface RoutingRules {
  /** Named rules that still send mail somewhere else (they keep winning over the catch-all). */
  rules: RoutingRule[];
  /**
   * The catch-all as it was before the app took it; restored when the domain is removed. Before the domain is
   * connected (setup step 3, the domain add dialog) this is the zone's current catch-all, the one the app will
   * replace (null when it already sends to this app).
   */
  previousCatchAll: CatchAllView | null;
  /**
   * Where a copy of every mail this domain receives goes now (the replaced catch-all's forward, kept by choice).
   * null = not decided yet (the domain is not connected).
   */
  catchAllCopy: string[] | null;
}

export type ZoneMailState =
  /** Email Routing on, nothing else receives mail. */
  | 'routing'
  /** Email Routing off and no MX records: can be turned on. */
  | 'free'
  /** MX records point to another mail service (Google Workspace…). Turning on routing stops that mailbox. */
  | 'other_mail';

export interface ZoneInfo {
  id: string;
  name: string;
  accountId: string;
  /** Cloudflare zone status; anything but active means DNS is not on Cloudflare yet. */
  status: 'active' | 'pending' | 'moved' | 'other';
  /** Cloudflare plan name ("Free Website"…), when the token may read it. */
  plan: string | null;
  /** Name servers Cloudflare assigned (shown when DNS still has to move). */
  nameServers: string[];
  mail: ZoneMailState;
  /** Already connected to this app's Worker. */
  connected: boolean;
}

export type TokenProblem =
  /** Not shaped like a Cloudflare API token (copied partly, spaces). */
  | 'token_format'
  /** Cloudflare refused the token, or it is disabled/expired. */
  | 'token_invalid'
  /** Valid token without every permission in `missing`. */
  | 'cf_permission'
  /** The setup domain is not a zone in the token's account(s). */
  | 'zone_missing'
  /** The token reaches several accounts and no domain or account picks one: ask (`accounts`). */
  | 'account_choice'
  /**
   * A Worker is already connected and this token is for another Cloudflare account, or cannot see the app's
   * Worker there: the app's database, files and Worker stay in the connected account.
   */
  | 'other_account'
  /** The domain is a subdomain (or www.) of a zone in the account: setup takes the zone's apex (`zones` has it). */
  | 'not_apex'
  | 'cf_throttled'
  | 'network';

export interface TokenCheckInput {
  token: string;
  /** The domain from setup step 1; picks the account that holds it. */
  domain?: string | null;
  /** The account the person picked after `account_choice`. */
  accountId?: string | null;
}

export interface TokenCheck {
  ok: boolean;
  problem: TokenProblem | null;
  /** user = cfut_ token (My Profile › API Tokens); account = cfat_ token (Manage Account › API Tokens). */
  tokenKind: 'user' | 'account' | null;
  /**
   * Permissions the token lacks. With `cf_permission` at least one is required (`use: 'receiving'`); with
   * `ok` they are all optional (a warning naming the feature that needs each).
   */
  missing: MissingPermission[];
  accounts: { id: string; name: string }[];
  /** The account the app will use; null while the person still has to pick one. */
  accountId: string | null;
  /** The setup domain's zone, when a domain was given and found. */
  zoneId: string | null;
  zones: ZoneInfo[];
  /** R2 needs a one-time subscription in the dashboard (free tier; checkout asks for a payment method). null = not checked. */
  r2Enabled: boolean | null;
  /** Dashboard page where R2 is enabled. */
  r2Url: string | null;
}

export type ProvisionStep =
  | 'd1'
  | 'migrations'
  | 'r2'
  | 'worker'
  | 'secrets'
  | 'workers_dev'
  | 'cron'
  | 'routing'
  /** The domain's row in the Worker database (keeps the previous catch-all for removal). */
  | 'domain'
  /**
   * The catch-all now goes to the Worker; `params.replaced` = the addresses the previous catch-all forwarded to,
   * `params.copied` = 1 when they keep getting a copy of this domain's mail.
   */
  | 'catch_all'
  | 'sending';

export type ProvisionProblem =
  /** The token lacks a permission for this step (`params.group`). */
  | 'cf_permission'
  /** R2 is not enabled on the account: `params.url` is the dashboard page. */
  | 'r2_not_enabled'
  /**
   * The domain's MX points to another mail service (`params.mx`: its MX hosts, comma-separated, when DNS could be
   * read); re-run with `skipReceiving` to continue without receiving.
   */
  | 'cf_mx_external'
  /** The zone is not active on Cloudflare DNS yet. */
  | 'cf_dns_external'
  /**
   * Email Routing is on but Cloudflare's DNS check failed (`params.status`: misconfigured…), e.g. another
   * service's SPF record at the apex: mail would not arrive until the DNS records are fixed.
   */
  | 'routing_dns'
  /** No workers.dev subdomain name was free. */
  | 'workers_dev_unavailable'
  | 'cf_throttled'
  /** The app bundle (worker.json, index.js or migrations) is missing or broken. */
  | 'bundle_invalid'
  | 'network'
  /** Any other Cloudflare refusal (see `diagnostic`). */
  | 'cf_error';

export interface ProvisionEvent {
  step: ProvisionStep;
  /** skipped = it already existed (or `skipReceiving`); re-running is always safe. */
  status: 'running' | 'done' | 'failed' | 'skipped';
  /** Names/numbers for the phrase (e.g. database name, dashboard URL). */
  params?: Record<string, string | number>;
  /** Fixed status when failed. */
  problem?: ProvisionProblem;
  /** Raw provider message, for "Copy diagnostics" only. Never contains a secret. */
  diagnostic?: string;
}

export interface ProvisionInput {
  accountId: string;
  zoneId: string;
  workspaceName: string;
  language: 'ko' | 'en';
  timezone: string;
  /** After `cf_mx_external`: finish without turning on receiving for this zone (the other mail service keeps working). */
  skipReceiving?: boolean;
  /**
   * When the catch-all the app replaces forwarded somewhere: keep sending a copy of this domain's mail there.
   * Absent = yes (the person saw and could untick it before the run).
   */
  catchAllCopy?: boolean;
}

/** Body of POST /host/domains/:zoneId/add (same choice as setup's). */
export interface DomainAddInput {
  catchAllCopy?: boolean;
  /** Cloudflare sending mode: onboard this domain for Email Sending too. Default true. */
  sending?: boolean;
}

export interface RuleDecision {
  /** A rule id from RoutingRules.rules, or 'catch_all' for the previous catch-all. */
  ruleId: string;
  /**
   * keep = the rule stays (mail to that address keeps going only there); move = the app receives it;
   * move_copy = the app receives it and forwards a copy to the old destination (must be a verified address).
   * For 'catch_all' keep and move mean the same (the app already has the catch-all: the copy is off);
   * move_copy forwards a copy of every mail this domain receives to the old catch-all's addresses.
   */
  action: 'keep' | 'move' | 'move_copy';
}

export interface ApplyRulesResult {
  applied: boolean;
  /** move_copy destinations that are not verified yet. Cloudflare mailed each a link; nothing was changed. */
  unverified: string[];
}

export interface ReceiveTest {
  /** Address to send the test mail to (a fresh local part on the connected domain). */
  address: string;
  startedAt: string;
  arrived: boolean;
  messageId: string | null;
}

/** Saved setup progress ("Save and finish later"). Never contains secrets. */
export interface SetupState {
  step: number;
  domain: string | null;
  accountId: string | null;
  zoneId: string | null;
  completed: number[];
  /** Provisioning steps finished so far. Written by the host; ignored when a screen saves the state. */
  provisioned: ProvisionStep[];
  /** Provisioning finished without receiving (after `cf_mx_external`). Written by the host. */
  skipReceiving?: boolean;
}

// ── Domains (설정 › 도메인) ───────────────────────────────────────────────

export type DomainOptionState =
  | 'active'
  | 'available'
  | 'dns_outside'
  | 'other_mail'
  /** The token cannot reach this zone (created with a narrower scope), or mail arrived for a name outside the account's zones. */
  | 'out_of_scope';

export interface DomainOption {
  /** null for an out-of-scope name that is not a zone the token can list. */
  zoneId: string | null;
  name: string;
  state: DomainOptionState;
  /** Connected domains only: Cloudflare Email Sending onboarding, as stored. */
  cfSending?: CfSendingState;
  /** Connected domains only: the domain in the connected Resend account (verified = can send through Resend). */
  resendStatus?: ResendDomainState;
  /** Connected domains only: where a copy of its mail goes (the replaced catch-all's forward). */
  copyTo?: string[];
  /** Connected domains only: the addresses the replaced catch-all forwarded to (what the copy can be turned on for). */
  copyFrom?: string[];
  /** Connected domains only: addresses whose own routing rule was moved into the app (put back on removal). */
  moved?: string[];
  /** dns_outside only: the name servers Cloudflare assigned the zone, set at the registrar to activate it. */
  nameServers?: string[];
}

/** POST /host/domains/:zoneId/remove. */
export interface DomainRemoveResult {
  ok: true;
  /**
   * Rules that could not be put back as they were (a destination deleted since…): `catch_all` and/or moved
   * addresses. The catch-all then falls back to Cloudflare's default (off); those addresses get no mail.
   */
  unrestored: string[];
}

/** PUT /host/domains/:zoneId/copy: turn the copy to the replaced catch-all's addresses on or off. */
export interface DomainCopyInput {
  on: boolean;
}

/** Cloudflare Email Sending onboarding of one domain. */
export interface SendingDomainStatus {
  zoneId: string;
  domain: string;
  /** ready = sending works; the others usually clear within 5–15 minutes of onboarding. */
  status: 'ready' | 'unconfigured' | 'unlocked' | 'misconfigured';
  /** Cloudflare's DNS check codes (mx.foreign, spf.multiple…), for "Copy diagnostics". */
  errors: string[];
}

/**
 * One DNS record Resend needs for a domain, against the zone as it is now:
 *  - add: nothing under that name and type yet, the app adds it;
 *  - present: the same record is there already;
 *  - conflict: a record there clashes (another MX or CNAME value, a CNAME on the name, a second SPF, another key on
 *    a DKIM selector; any other TXT is not a clash). The app never changes it: the person fixes it by hand with
 *    `merged` (SPF) or `value`;
 *  - skipped: never written by the app (the domain's own MX, which is the app's receiving, or a name outside the zone).
 */
export type ResendRecordState = 'add' | 'present' | 'conflict' | 'skipped';

/**
 * Why a record is skipped, or what kind of conflict it is, when the screen says more than the state:
 *  - optional: not needed to send (tracking, Forge, receiving): never written, never blocks the verification;
 *  - outside: the name is not inside the domain (never written);
 *  - type: a record type the app does not write (only MX, TXT, CNAME);
 *  - apex_mx: an MX on the domain itself, which is the app's receiving (never touched);
 *  - spf_multiple: two or more SPF records on the name already (they break each other): merge them into one;
 *  - quotes: a TXT value with quote marks left after its quoted strings are read (never written: it would not be the
 *    value Resend checks for).
 */
export type ResendRecordReason = 'optional' | 'outside' | 'type' | 'apex_mx' | 'spf_multiple' | 'quotes';

export interface ResendDnsRecord {
  /** Resend's label: SPF, DKIM, Tracking… */
  purpose: string;
  type: string;
  /** Full name, zone included (as Resend gave it when it is outside the domain). */
  name: string;
  value: string;
  /** MX only. */
  priority: number | null;
  state: ResendRecordState;
  /** A sending record (SPF, DKIM): the verification is requested only when every one of them is in DNS. */
  required: boolean;
  reason?: ResendRecordReason;
  /** conflict: the values the zone holds there (left as they are). */
  existing: string[];
  /**
   * SPF conflict only: the existing SPF with Resend's mechanisms added, for the person to paste over theirs (the app
   * never writes it); null when that merge is not safe to suggest (redirect=, the same include already there, more
   * than 10 lookups, `+all`, a term after `all`, a malformed term, two SPF records): merged by hand. Absent on every
   * other record.
   */
  merged?: string | null;
}

/** GET /host/domains/:zoneId/resend, POST …/resend/prepare: a connected domain's Resend setup. */
export interface ResendDnsPlan {
  zoneId: string;
  domain: string;
  /** false: the connected Resend account does not have the domain yet (GET only; prepare adds it). */
  inResend: boolean;
  /** Resend's domain status: not_started, pending, verified, partially_verified, partially_failed, failed, temporary_failure. */
  status: string | null;
  region: string | null;
  records: ResendDnsRecord[];
  /**
   * What applying this plan would write: apply takes it back and writes nothing when the plan read again differs
   * (the zone or Resend changed since the confirm): the `plan_changed` event then brings the fresh plan.
   */
  fingerprint: string;
}

/** POST /host/domains/:zoneId/resend/apply: the fingerprint of the plan the person confirmed. */
export interface ResendDnsApplyInput {
  fingerprint: string;
}

/**
 * POST /host/domains/:zoneId/resend/apply (NDJSON): `plan` first (what will be written), one `record` per
 * record of the plan as it is handled, then `done` with the plan read again. A retry adds only what is missing.
 * `plan_changed` instead (and nothing written) when the plan read now is not the one confirmed.
 */
export type ResendDnsEvent =
  | { type: 'plan'; plan: ResendDnsPlan }
  | { type: 'plan_changed'; plan: ResendDnsPlan }
  | {
      type: 'record';
      index: number;
      result: 'added' | 'present' | 'conflict' | 'skipped' | 'failed';
      /**
       * failed: permission = the Cloudflare token cannot edit DNS; refused = Cloudflare refused the record;
       * audit = the audit log could not be written first, so nothing was written; error = anything else.
       */
      problem?: 'permission' | 'refused' | 'audit' | 'error';
      diagnostic?: string;
    }
  | {
      type: 'done';
      plan: ResendDnsPlan;
      verifyRequested: boolean;
      /** The verification request was due but did not go out (audit = its audit row could not be written first). */
      verifyProblem?: 'audit' | 'error';
    }
  | { type: 'error'; message: string };

// ── Connections ─────────────────────────────────────────────────────────

export interface ResendConnectInput {
  /** A Full access key: the host lists domains and creates the webhook with it. */
  key: string;
  plan: { daily: number | null; monthly: number | null };
}

/**
 * AI connection. `via: 'api'` stores the key (host + Worker secret: automatic AI works only this way).
 * `via: 'cli'` uses the person's own Claude Code / Codex login for work they start; automatic AI stays off
 * unless a key is also stored.
 */
export interface AiConnectInput {
  via: AiVia;
  provider: AiProvider;
  /** Required for via 'api'. Via 'cli': empty runs the CLI's own default model. */
  model: string;
  /** Required for via 'api'. */
  key?: string;
  /** Required for via 'cli'. */
  cli?: CliId;
}

/**
 * AI as this device uses it for work a person starts (GET /host/connections/ai). Each device keeps its own
 * choice; the Worker holds the API key only for automatic work. `via: null`: nothing chosen on this device.
 */
export interface AiHostState {
  via: AiVia | null;
  provider: AiProvider | null;
  model: string | null;
  cli: CliId | null;
  /** The API key is stored on this device (Studio and chat in API mode need it here). */
  keyOnDevice: boolean;
}

export interface AiModelOption {
  id: string;
  name: string;
  known: boolean;
}

export interface TelegramConnectInput {
  botToken: string;
}

export interface TelegramConnectResult {
  /** The bot's @username. */
  botName: string;
  /** t.me link with a one-time start code: pressing Start links the person's chat. */
  startLink: string;
}

export interface DiscordConnectInput {
  applicationId: string;
  /** Optional: read from the application with the bot token; when given it must match. */
  publicKey?: string;
  botToken: string;
  /** A channel in the user's own server where the bot was added (bots cannot DM people they share no server with). */
  channelId: string;
  /**
   * The Discord user whose approval buttons count (Developer Mode › right-click your profile › Copy User ID).
   * Without it, approvals are decided in the app and Telegram only; other staff of the server never can.
   */
  userId?: string | null;
}

export interface DiscordConnectResult {
  botName: string;
  /** Paste into Developer Portal › General Information › Interactions Endpoint URL (approval buttons). */
  interactionsUrl: string;
}

/** GET /host/connections/discord: the Interactions Endpoint URL, shown on the connected card. */
export interface DiscordHostState {
  interactionsUrl: string;
}

/**
 * Why a detected CLI cannot be picked: status codes the screen maps to copy (every one, like the alert codes).
 * cli_npm_shim = on Windows only npm's .cmd shim was found (not run); cli_check_failed = found, but the status
 * check could not start it.
 */
export const CLI_PROBLEMS = ['cli_missing', 'cli_login_required', 'cli_npm_shim', 'cli_check_failed'] as const;
export type CliProblem = (typeof CLI_PROBLEMS)[number];

export interface CliStatusView {
  id: CliId;
  installed: boolean;
  signedIn: boolean | null;
  version: string | null;
  problem: CliProblem | null;
}

// ── AI work a person starts ─────────────────────────────────────────────

export interface AiTarget {
  via: AiVia;
  cli?: CliId;
}

export interface DraftEmailInput extends AiTarget {
  /** studio (default) = a block spec for the studio; text = a plain-text email ({ subject, text }). */
  kind?: 'studio' | 'text';
  /** The conversation so far (user turns are instructions, assistant turns are previous specs as JSON). */
  messages: { role: 'user' | 'assistant'; content: string }[];
  /** The email being edited: a spec (studio) or { subject, text } (text). */
  currentSpec?: unknown;
}

export interface DraftEmailResult {
  /** A validated spec (studio) or { subject, text } (text). */
  spec: unknown;
  /** Short note from the model about what changed. */
  note: string;
  /** What this call used (the host's calls are not recorded in the Worker's AI usage). */
  usage: AiUsageReport;
}

export interface ReplyDraftInput extends AiTarget {
  messageId: string;
  /** "Request changes" line. */
  instruction?: string;
}

export interface ReplyDraftResult {
  text: string;
  usage: AiUsageReport;
}

// ── AI chat (F43) ───────────────────────────────────────────────────────

/** What the chat's tools may do. 'admin' is never given to a chat. */
export type ChatScope = Exclude<Scope, 'admin'>;
export const CHAT_DEFAULT_SCOPES: readonly ChatScope[] = ['read', 'draft'];

/**
 * POST /host/chat. The answer is an NDJSON stream of ChatEvent; the first event is `session`.
 * API mode keeps the conversation and any waiting approvals in the host for 30 minutes after the last call;
 * local CLI mode keeps the CLI's own session id. An unknown or expired sessionId is a 404: start again
 * without it, sending the conversation so far in `messages`.
 */
export interface ChatInput extends AiTarget {
  /** From the `session` event: continue that conversation. */
  sessionId?: string | null;
  /** New session: the conversation so far. Live session: only the new user turn, or none when only deciding. */
  messages: ChatTurn[];
  /** Fixed when the session starts. Default CHAT_DEFAULT_SCOPES. */
  scopes?: ChatScope[];
  /** Answers to this session's `approval` cards. */
  decisions?: ChatDecision[];
}

export interface ChatDecision {
  callId: string;
  approve: boolean;
  /** Edited body text to send instead of the drafted one (mail cards only). */
  text?: string;
}

export type ChatTurn =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls?: { id: string; name: string; input: unknown }[] }
  | { role: 'tool'; toolCallId: string; name: string; output: unknown };

/** The mail an approval card shows. */
/** A mail on a chat approval card: everything that goes out (the Worker's Approval when there is one). */
export interface ChatMailPreview {
  from: string | null;
  fromName: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string | null;
  attachments: { filename: string; contentType: string; size: number }[];
  forwardOf: ApprovalForward | null;
  original: ApprovalOriginal | null;
}

/** One line of the NDJSON stream from POST /host/chat. */
export type ChatEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; name: string; output: unknown; ok: boolean }
  /**
   * A tool waits for the person. Write and send tools have not run yet (approve = run it). Draft tools already
   * put the mail in the approval queue (`approvalId`, also visible in Approvals, Telegram, Discord): approve =
   * send it, reject = reject it. Answer with `decisions` in the next POST /host/chat of this session.
   */
  | {
      type: 'approval';
      callId: string;
      name: string;
      kind: 'draft' | 'write' | 'send';
      input: unknown;
      mail: ChatMailPreview | null;
      approvalId: string | null;
    }
  /** End of this stream. `pending`: approval callIds still waiting (the conversation continues after them). */
  | { type: 'done'; usage?: { costUsd: number }; pending: string[] }
  /** `problem`: an AlertCode (ai_*, cli_*) or 'tool_limit' | 'internal'. */
  | { type: 'error'; problem: string; message?: string };

// ── Agents (CLI/MCP) ────────────────────────────────────────────────────

export type AgentClient = 'claude-code' | 'codex' | 'claude-desktop' | 'cursor';
export const AGENT_CLIENTS: readonly AgentClient[] = ['claude-code', 'codex', 'claude-desktop', 'cursor'];
/** Display names of the clients (the default token name, the install dialog); a CliId is one of them. */
export const AGENT_CLIENT_NAME: Record<AgentClient, string> = { 'claude-code': 'Claude Code', codex: 'Codex', 'claude-desktop': 'Claude Desktop', cursor: 'Cursor' };

/** POST /host/agents/install. Makes a token with these scopes and an MCP entry for the client. */
export interface AgentInstallInput {
  client: AgentClient;
  /** Token name (audit actor). Default: the client's name. */
  name?: string;
  scopes: Scope[];
  /** false = do not touch the client's config; return the command/entry to paste. */
  write: boolean;
}

export interface AgentInstallResult {
  client: AgentClient;
  tokenId: string;
  /** Client config file that was (or would be) changed. */
  configPath: string;
  written: boolean;
  /** Copy of the config made before writing (same folder, timestamp suffix). null if there was no file or nothing was written. */
  backupPath: string | null;
  /**
   * File (0600) holding the Worker URL and the token. The client's MCP entry points at it with
   * EMAIL_BLAST_CONFIG, so the token is never in the client's config, the command or the snippet.
   */
  credentialsPath: string;
  /** Shell command equivalent, for pasting (claude-code, codex; null for clients without one). */
  command: string | null;
  /** The MCP entry (JSON, or TOML for codex) to paste when not written. */
  snippet: string;
  /** The client's previous token, revoked after the new entry was in place. */
  replacedTokenId: string | null;
}

/** GET /host/agents: clients this app installed an MCP entry for. */
export interface InstalledAgent {
  client: AgentClient;
  configPath: string;
  /** Our entry is present in the client's config. */
  configured: boolean;
  /** The client's config could not be read or parsed. */
  configError: string | null;
  credentialsPath: string;
  tokenId: string | null;
  name: string | null;
  scopes: Scope[];
  createdAt: string | null;
  /** From the Worker's token list; 'unknown' when it could not be read, 'missing' when we hold no token for it. */
  token: 'active' | 'revoked' | 'missing' | 'unknown';
}
