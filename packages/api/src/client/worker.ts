/** Worker API client: screens (through the host proxy), the host itself, and agents (CLI/MCP). */
import type { Ok, Page } from '../types/common.ts';
import type { Label, ListMessagesQuery, MailboxSummary, MessagePage, MessageDetail, MessagePatch, MessageSummary, ParsedUpdate } from '../types/mail.ts';
import type { ComposeInput, Draft, DraftInput, SendResult, SenderOption, Signature, SignatureInput } from '../types/compose.ts';
import type { Asset, AssetEntry, Template, TemplateInput, TemplateSummary } from '../types/content.ts';
import type { Limits, ListInput, ListMember, ListSummary, MailPurpose, MembersUpsert, SendDetail, SendInput, SendPreview, SendRecipient, SendSummary, Suppression, SuppressionReason, SuppressionsAdded } from '../types/bulk.ts';
import type { AiReplyDraft, AiUsage, AiUsageInput, Briefing } from '../types/ai.ts';
import type { Alert, Approval, Notification } from '../types/notify.ts';
import type { AddressEntry, Connections, DomainEntry, Settings, SettingsPatch } from '../types/settings.ts';
import type { AccessToken, AuditEntry, AuditQuery, CreatedToken, Device, TokenInput, WhoAmI } from '../types/agents.ts';
import type { Scope } from '../types/common.ts';
import { createHttp, enc, type ClientOptions, type Query } from './http.ts';

export function createClient(opts: ClientOptions) {
  const h = createHttp(opts);
  return {
    // Mail
    mailbox: () => h.json<MailboxSummary>('/api/mailbox'),
    /** The same counts, unless they still match `etag` (the sidebar's poll: unchanged answers carry no body). */
    mailboxIfChanged: (etag: string | null) => h.conditional<MailboxSummary>('/api/mailbox', etag),
    listMessages: (q: ListMessagesQuery = {}) => h.json<MessagePage>('/api/messages', { query: q as Query }),
    getMessage: (id: string) => h.json<MessageDetail>(`/api/messages/${enc(id)}`),
    getRaw: (id: string) => h.blob(`/api/messages/${enc(id)}/raw`),
    getThread: (threadId: string) => h.json<{ items: MessageDetail[] }>(`/api/threads/${enc(threadId)}`),
    patchMessage: (id: string, patch: MessagePatch) => h.json<MessageSummary>(`/api/messages/${enc(id)}`, { method: 'PATCH', body: patch }),
    saveParsed: (id: string, update: ParsedUpdate) => h.json<MessageSummary>(`/api/messages/${enc(id)}/parsed`, { body: update }),
    /** Out of Trash or Archive: received mail back to the inbox, sent mail back to Sent. */
    restoreMessage: (id: string) => h.json<MessageSummary>(`/api/messages/${enc(id)}/restore`, { method: 'POST' }),
    emptyTrash: () => h.json<{ deleted: number }>('/api/messages/trash', { method: 'DELETE' }),
    labels: () => h.json<Label[]>('/api/labels'),
    saveLabel: (label: Omit<Label, 'id'> & { id?: string }) => h.json<Label>('/api/labels', { body: label }),
    deleteLabel: (id: string) => h.json<Ok>(`/api/labels/${enc(id)}`, { method: 'DELETE' }),

    // Compose
    senders: () => h.json<SenderOption[]>('/api/senders'),
    send: (input: ComposeInput) => h.json<SendResult>('/api/send', { body: input }),
    drafts: (status?: Draft['status']) => h.json<Draft[]>('/api/drafts', { query: { status } }),
    getDraft: (id: string) => h.json<Draft>(`/api/drafts/${enc(id)}`),
    saveDraft: (input: DraftInput, id?: string) =>
      id ? h.json<Draft>(`/api/drafts/${enc(id)}`, { method: 'PUT', body: input }) : h.json<Draft>('/api/drafts', { body: input }),
    deleteDraft: (id: string) => h.json<Ok>(`/api/drafts/${enc(id)}`, { method: 'DELETE' }),
    /** Agents: create a draft that waits for approval instead of sending. */
    requestSend: (input: ComposeInput) => h.json<Approval>('/api/outbox', { body: input }),
    signatures: () => h.json<Signature[]>('/api/signatures'),
    saveSignature: (input: SignatureInput, id?: string) =>
      id ? h.json<Signature>(`/api/signatures/${enc(id)}`, { method: 'PUT', body: input }) : h.json<Signature>('/api/signatures', { body: input }),
    deleteSignature: (id: string) => h.json<Ok>(`/api/signatures/${enc(id)}`, { method: 'DELETE' }),

    // Emails (templates) and hosted images
    templates: () => h.json<TemplateSummary[]>('/api/templates'),
    getTemplate: (id: string) => h.json<Template>(`/api/templates/${enc(id)}`),
    saveTemplate: (input: TemplateInput, id?: string) =>
      id ? h.json<Template>(`/api/templates/${enc(id)}`, { method: 'PUT', body: input }) : h.json<Template>('/api/templates', { body: input }),
    duplicateTemplate: (id: string) => h.json<Template>(`/api/templates/${enc(id)}/duplicate`, { body: {} }),
    deleteTemplate: (id: string) => h.json<Ok>(`/api/templates/${enc(id)}`, { method: 'DELETE' }),
    /** One copy to `to` with the same subject prefix and footer a bulk send of this `purpose` gets. */
    testTemplate: (id: string, to: string, from: string, purpose: MailPurpose) =>
      h.json<Ok>(`/api/templates/${enc(id)}/test`, { body: { to, from, purpose } }),
    uploadAsset: (file: { filename: string; contentType: string; content: string }) => h.json<Asset>('/api/assets', { body: file }),
    /** The image library, newest first (with size, date and whether a template or signature uses it). */
    assets: (q: { cursor?: string; limit?: number } = {}) => h.json<Page<AssetEntry>>('/api/assets', { query: q }),
    /** Removes the hosted image for good: sent mail that shows it loses it. An agent deletes only its own, unused images. */
    deleteAsset: (id: string) => h.json<Ok>(`/api/assets/${enc(id)}`, { method: 'DELETE' }),

    // Lists and suppressions
    lists: () => h.json<ListSummary[]>('/api/lists'),
    createList: (input: ListInput) => h.json<ListSummary>('/api/lists', { body: input }),
    renameList: (id: string, input: ListInput) => h.json<ListSummary>(`/api/lists/${enc(id)}`, { method: 'PUT', body: input }),
    deleteList: (id: string) => h.json<Ok>(`/api/lists/${enc(id)}`, { method: 'DELETE' }),
    listMembers: (id: string, q: { q?: string; cursor?: string; limit?: number } = {}) =>
      h.json<Page<ListMember>>(`/api/lists/${enc(id)}/members`, { query: q }),
    upsertMembers: (id: string, input: MembersUpsert) => h.json<ListSummary>(`/api/lists/${enc(id)}/members`, { body: input }),
    removeMembers: (id: string, emails: string[]) => h.json<ListSummary>(`/api/lists/${enc(id)}/members/remove`, { body: { emails } }),
    suppressions: (q: { q?: string; cursor?: string } = {}) => h.json<Page<Suppression>>('/api/suppressions', { query: q }),
    addSuppression: (email: string, reason: SuppressionReason = 'manual') => h.json<Suppression>('/api/suppressions', { body: { email, reason } }),
    /** At most SUPPRESSION_BATCH_MAX addresses; one entry that is not an address refuses the whole call. */
    addSuppressions: (emails: string[], reason: SuppressionReason = 'manual') =>
      h.json<SuppressionsAdded>('/api/suppressions/batch', { body: { emails, reason } }),
    /** The suppressed ones among these addresses (at most SUPPRESSION_BATCH_MAX). */
    lookupSuppressions: (emails: string[]) => h.json<Suppression[]>('/api/suppressions/lookup', { body: { emails } }),
    removeSuppression: (email: string) => h.json<Ok>(`/api/suppressions/${enc(email)}`, { method: 'DELETE' }),

    // Bulk sends
    sends: (q: { status?: string; cursor?: string } = {}) => h.json<Page<SendSummary>>('/api/sends', { query: q }),
    getSend: (id: string) => h.json<SendDetail>(`/api/sends/${enc(id)}`),
    previewSend: (input: SendInput) => h.json<SendPreview>('/api/sends/preview', { body: input }),
    /** Start now (`at` absent) or schedule. Content and recipients are fixed at this moment. */
    startSend: (input: SendInput, at?: string | null) => h.json<SendSummary>('/api/sends', { body: { ...input, at: at ?? null } }),
    stopSend: (id: string) => h.json<SendSummary>(`/api/sends/${enc(id)}/stop`, { body: {} }),
    resumeSend: (id: string) => h.json<SendSummary>(`/api/sends/${enc(id)}/resume`, { body: {} }),
    /** Queue the failed recipients again (never one whose mail may have gone out). 409 when none can be retried. */
    retryFailedSend: (id: string) => h.json<SendSummary>(`/api/sends/${enc(id)}/retry-failed`, { body: {} }),
    cancelSchedule: (id: string) => h.json<SendSummary>(`/api/sends/${enc(id)}/cancel`, { body: {} }),
    sendRecipients: (id: string, q: { status?: string; q?: string; cursor?: string } = {}) =>
      h.json<Page<SendRecipient>>(`/api/sends/${enc(id)}/recipients`, { query: q }),
    limits: () => h.json<Limits>('/api/limits'),

    // AI (automatic work happens in the Worker)
    aiDraft: (messageId: string) => h.json<AiReplyDraft | null>(`/api/ai/drafts/${enc(messageId)}`),
    /**
     * Make or remake the reply draft with the Worker's API key. Past the daily count or the budget it is 429
     * rate_limited; `force` (the person's "make anyway", app only) skips both.
     */
    makeAiDraft: (messageId: string, instruction?: string, opts: { force?: boolean } = {}) =>
      h.json<AiReplyDraft>(`/api/ai/drafts/${enc(messageId)}`, { body: { instruction, ...(opts.force ? { force: true } : {}) } }),
    saveAiDraftText: (messageId: string, text: string) => h.json<AiReplyDraft>(`/api/ai/drafts/${enc(messageId)}`, { method: 'PUT', body: { text } }),
    aiUsage: () => h.json<AiUsage>('/api/ai/usage'),
    /** The host after its own API key call (device token only): counted toward usage and the budget. */
    reportAiUsage: (input: AiUsageInput) => h.json<Ok>('/api/ai/usage', { body: input }),
    briefings: () => h.json<Briefing[]>('/api/ai/briefings'),

    // Notifications, alerts, approvals
    notifications: (q: { cursor?: string; unread?: boolean } = {}) => h.json<Page<Notification>>('/api/notifications', { query: q }),
    markNotifications: (ids: string[] | 'all') => h.json<Ok>('/api/notifications/read', { body: { ids } }),
    alerts: () => h.json<Alert[]>('/api/alerts'),
    approvals: (status: 'pending' | 'all' = 'pending') => h.json<Approval[]>('/api/approvals', { query: { status } }),
    /** approve: `contentHash` is the Approval's as shown; a draft changed since is refused (409). */
    decideApproval: (id: string, decision: 'approve' | 'reject' | 'revise', input: { text?: string; instruction?: string; contentHash?: string } = {}) =>
      h.json<Approval>(`/api/approvals/${enc(id)}`, { body: { decision, ...input } }),

    // Settings
    settings: () => h.json<Settings>('/api/settings'),
    patchSettings: (patch: SettingsPatch) => h.json<Settings>('/api/settings', { method: 'PATCH', body: patch }),
    connections: () => h.json<Connections>('/api/connections'),
    addresses: () => h.json<AddressEntry[]>('/api/addresses'),
    saveAddress: (entry: { address: string; name?: string | null }) => h.json<AddressEntry>('/api/addresses', { body: entry }),
    deleteAddress: (address: string) => h.json<Ok>(`/api/addresses/${enc(address)}`, { method: 'DELETE' }),
    domains: () => h.json<DomainEntry[]>('/api/domains'),

    // Agent tokens and audit
    /** The calling token's actor and scopes (any token). */
    whoami: () => h.json<WhoAmI>('/api/whoami'),
    tokens: () => h.json<AccessToken[]>('/api/tokens'),
    /** The token value is in the answer only; it cannot be read again. */
    createToken: (name: string, scopes: Scope[]) => h.json<CreatedToken>('/api/tokens', { body: { name, scopes } satisfies TokenInput }),
    revokeToken: (id: string) => h.json<Ok>(`/api/tokens/${enc(id)}`, { method: 'DELETE' }),
    devices: () => h.json<Device[]>('/api/devices'),
    revokeDevice: (id: string) => h.json<Ok>(`/api/devices/${enc(id)}`, { method: 'DELETE' }),
    audit: (q: AuditQuery = {}) => h.json<Page<AuditEntry>>('/api/audit', { query: { ...q } }),
  };
}

export type ApiClient = ReturnType<typeof createClient>;
