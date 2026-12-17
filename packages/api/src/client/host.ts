/** Host client for screens (same origin: desktop app:// or the Linux server). */
import type { Ok } from '../types/common.ts';
import type {
  AgentInstallInput,
  AgentInstallResult,
  AiConnectInput,
  AiHostState,
  AiModelOption,
  AppConfig,
  ApplyRulesResult,
  ChatEvent,
  ChatInput,
  CliStatusView,
  DiscordConnectInput,
  DiscordConnectResult,
  DiscordHostState,
  DomainAddInput,
  DomainCopyInput,
  DomainOption,
  DomainRemoveResult,
  DraftEmailInput,
  DraftEmailResult,
  InstalledAgent,
  ProvisionEvent,
  ProvisionInput,
  ReceiveTest,
  ReplyDraftInput,
  ReplyDraftResult,
  ResendConnectInput,
  ResendDnsApplyInput,
  ResendDnsEvent,
  ResendDnsPlan,
  RoutingRules,
  RuleDecision,
  SendingDomainStatus,
  SetupState,
  TelegramConnectInput,
  TelegramConnectResult,
  TokenCheck,
  TokenCheckInput,
} from '../types/host.ts';
import type { AiProvider } from '../types/ai.ts';
import type { Limits } from '../types/bulk.ts';
import { createHttp, enc, readNdjson, type ClientOptions } from './http.ts';

export function createHostClient(opts: ClientOptions = { baseUrl: '' }) {
  const h = createHttp(opts);
  return {
    config: () => h.json<AppConfig>('/app-config'),
    signIn: (password: string) => h.json<Ok>('/auth/login', { body: { password } }),
    signOut: () => h.json<Ok>('/auth/logout', { body: {} }),

    // Setup
    setupState: () => h.json<SetupState | null>('/host/setup/state'),
    saveSetupState: (state: SetupState) => h.json<Ok>('/host/setup/state', { method: 'PUT', body: state }),
    /** Checks the token, picks the account (by `domain`) and every permission; stores the token only when it passes. */
    checkToken: (input: TokenCheckInput) => h.json<TokenCheck>('/host/setup/token', { body: input }),
    provision: async function* (input: ProvisionInput, signal?: AbortSignal) {
      yield* readNdjson<ProvisionEvent>(await h.stream('/host/setup/provision', input, signal));
    },
    routingRules: (zoneId: string) => h.json<RoutingRules>('/host/setup/rules', { query: { zoneId } }),
    applyRules: (zoneId: string, decisions: RuleDecision[]) => h.json<ApplyRulesResult>('/host/setup/rules', { body: { zoneId, decisions } }),
    startReceiveTest: (zoneId: string) => h.json<ReceiveTest>('/host/setup/receive-test', { body: { zoneId } }),
    receiveTest: () => h.json<ReceiveTest | null>('/host/setup/receive-test'),
    finishSetup: () => h.json<Ok>('/host/setup/finish', { body: {} }),
    /** After this device was revoked: a new device token (the revoked one stays revoked). */
    reconnectDevice: () => h.json<Ok>('/host/setup/device', { body: {} }),

    // Domains
    domainOptions: () => h.json<DomainOption[]>('/host/domains'),
    addDomain: async function* (zoneId: string, signal?: AbortSignal, input: DomainAddInput = {}) {
      yield* readNdjson<ProvisionEvent>(await h.stream(`/host/domains/${enc(zoneId)}/add`, input, signal));
    },
    /** Puts back the catch-all and the routing rules the app took over; `unrestored` names any that could not be. */
    removeDomain: (zoneId: string) => h.json<DomainRemoveResult>(`/host/domains/${enc(zoneId)}/remove`, { body: {} }),
    /** Turns the copy of the domain's mail to the replaced catch-all's addresses on or off. */
    setDomainCopy: (zoneId: string, input: DomainCopyInput) => h.json<Ok>(`/host/domains/${enc(zoneId)}/copy`, { method: 'PUT', body: input }),
    /** Onboards the domain to Cloudflare Email Sending (and picks Cloudflare sending when none is set). */
    enableCloudflareSending: (zoneId: string) => h.json<SendingDomainStatus>(`/host/domains/${enc(zoneId)}/sending`, { body: {} }),
    cloudflareSendingStatus: (zoneId: string) => h.json<SendingDomainStatus>(`/host/domains/${enc(zoneId)}/sending`),
    /** A connected domain's Resend status and DNS records against its zone (nothing written in DNS). */
    resendDns: (zoneId: string) => h.json<ResendDnsPlan>(`/host/domains/${enc(zoneId)}/resend`),
    /** Registers the domain with Resend (the one there is kept) and returns the records the confirm lists. */
    prepareResendDns: (zoneId: string) => h.json<ResendDnsPlan>(`/host/domains/${enc(zoneId)}/resend/prepare`, { body: {} }),
    /**
     * Writes the missing sending records of the confirmed plan (never changes one) and asks Resend to verify;
     * `plan_changed` and nothing written when the plan read now is not the confirmed one.
     */
    applyResendDns: async function* (zoneId: string, fingerprint: string, signal?: AbortSignal) {
      yield* readNdjson<ResendDnsEvent>(await h.stream(`/host/domains/${enc(zoneId)}/resend/apply`, { fingerprint } satisfies ResendDnsApplyInput, signal));
    },

    // Connections (secrets go to the host and Worker secrets, never back to the screen)
    connectResend: (input: ResendConnectInput) => h.json<Ok>('/host/connections/resend', { method: 'PUT', body: input }),
    disconnectResend: () => h.json<Ok>('/host/connections/resend', { method: 'DELETE' }),
    aiModels: (provider: AiProvider, key?: string) => h.json<AiModelOption[]>('/host/ai/models', { body: { provider, key } }),
    aiState: () => h.json<AiHostState>('/host/connections/ai'),
    connectAi: (input: AiConnectInput) => h.json<Ok>('/host/connections/ai', { method: 'PUT', body: input }),
    disconnectAi: () => h.json<Ok>('/host/connections/ai', { method: 'DELETE' }),
    connectTelegram: (input: TelegramConnectInput) => h.json<TelegramConnectResult>('/host/connections/telegram', { method: 'PUT', body: input }),
    disconnectTelegram: () => h.json<Ok>('/host/connections/telegram', { method: 'DELETE' }),
    discordState: () => h.json<DiscordHostState>('/host/connections/discord'),
    connectDiscord: (input: DiscordConnectInput) => h.json<DiscordConnectResult>('/host/connections/discord', { method: 'PUT', body: input }),
    disconnectDiscord: () => h.json<Ok>('/host/connections/discord', { method: 'DELETE' }),
    /** Reads Cloudflare's sending limits into the Worker settings (clamping the cap). Call before opening the send dialog. */
    refreshLimits: () => h.json<Limits>('/host/limits/refresh', { body: {} }),
    cliStatus: () => h.json<CliStatusView[]>('/host/ai/cli'),

    // AI work a person starts (API key copy on this machine, or a local CLI)
    draftEmail: (input: DraftEmailInput) => h.json<DraftEmailResult>('/host/ai/draft-email', { body: input }),
    /** `signal` cancels the request; the host then stops the local CLI it started for it. */
    replyDraft: (input: ReplyDraftInput, signal?: AbortSignal) => h.json<ReplyDraftResult>('/host/ai/reply-draft', { body: input, signal }),
    chat: async function* (input: ChatInput, signal?: AbortSignal) {
      yield* readNdjson<ChatEvent>(await h.stream('/host/chat', input, signal));
    },

    // Agents
    agents: () => h.json<InstalledAgent[]>('/host/agents'),
    installAgent: (input: AgentInstallInput) => h.json<AgentInstallResult>('/host/agents/install', { body: input }),
  };
}

export type HostClient = ReturnType<typeof createHostClient>;
