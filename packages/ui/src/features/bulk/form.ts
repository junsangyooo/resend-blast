import type { ListSummary, MailPurpose, SendInput, SendMode, SendPreview, SenderOption, Settings, TemplateSummary } from '@email-blast/api';
import { kstInputToDate, toKstParts, zoneOffsetMinutes } from '@email-blast/core/kst';
import { isValidEmail, parseRecipientGrid } from '@email-blast/core/recipients';
import { validateScheduleTime } from '@email-blast/core/schedule-rules';

/** The bulk send screen's inputs, section by section (1 이메일 · 2 받는 사람 · 3 보낸 사람 · 4 확인 · 5 발송 시점). */
export interface BulkForm {
  templateId: string;
  /** Mail type (section 4): a required choice, '' until the person picks one. */
  purpose: MailPurpose | '';
  /** Optional; the send list shows the template name when empty. */
  name: string;
  listIds: string[];
  excludeListIds: string[];
  /** Addresses left out of this send, pasted or typed (one per line, commas, "이름 <주소>"). */
  excludeText: string;
  skipPrior: boolean;
  from: string;
  fromName: string;
  replyTo: string;
  /** Cloudflare mode: "transactional recipients only" ticked. */
  transactional: boolean;
  when: 'now' | 'later';
  date: string;
  time: string;
  timezone: string;
}

export type Step = 'email' | 'recipients' | 'sender' | 'check' | 'when';
export const STEPS: Step[] = ['email', 'recipients', 'sender', 'check', 'when'];

export type FormProblem =
  | 'template'
  | 'lists'
  | 'exclude_invalid'
  | 'from'
  | 'from_blocked'
  | 'reply_to'
  | 'purpose'
  | 'ad_needs_resend'
  | 'transactional'
  | 'schedule_invalid'
  | 'too_soon'
  | 'too_far';

/** Problems of each section with what the person typed, and the first section to fix (null: ready to check). */
export interface FormCheck {
  problems: Partial<Record<Step, FormProblem[]>>;
  first: Step | null;
  /** The schedule instant (ISO, UTC) when `when` is 'later' and valid. */
  at: string | null;
}

/** Exclusions as addresses; lines without an address are counted so the screen can say so. */
export function excludedEmails(text: string): { emails: string[]; invalid: number } {
  if (!text.trim()) return { emails: [], invalid: 0 };
  const r = parseRecipientGrid(text);
  return { emails: r.rows.map((x) => x.email), invalid: r.ignored.length };
}

export function validateForm(form: BulkForm, ctx: { mode: SendMode; senders: SenderOption[]; now: number }): FormCheck {
  const problems: Partial<Record<Step, FormProblem[]>> = {};
  const add = (step: Step, p: FormProblem) => (problems[step] ??= []).push(p);

  if (!form.templateId) add('email', 'template');

  if (form.listIds.length === 0) add('recipients', 'lists');
  if (excludedEmails(form.excludeText).invalid > 0) add('recipients', 'exclude_invalid');

  const sender = ctx.senders.find((s) => s.address === form.from);
  if (!form.from) add('sender', 'from');
  else if (!sender?.canSend) add('sender', 'from_blocked');
  if (form.replyTo.trim() && !isValidEmail(form.replyTo)) add('sender', 'reply_to');

  if (!form.purpose) add('check', 'purpose');
  else if (form.purpose === 'ad' && ctx.mode === 'cloudflare') add('check', 'ad_needs_resend');
  if (ctx.mode === 'cloudflare' && !form.transactional) add('check', 'transactional');

  let at: string | null = null;
  if (form.when === 'later') {
    const d = kstInputToDate(form.date, form.time, form.timezone);
    const problem = d ? validateScheduleTime(d, ctx.now) : 'invalid';
    if (problem === 'invalid') add('when', 'schedule_invalid');
    else if (problem) add('when', problem);
    else at = d!.toISOString();
  }

  return { problems, first: STEPS.find((s) => problems[s]?.length) ?? null, at };
}

/**
 * The request body for preview and start (the schedule time goes separately). Start is only offered once a mail
 * type is chosen (validateForm); until then the preview, which only counts recipients, asks as a notice.
 */
export function toSendInput(form: BulkForm): SendInput {
  return {
    name: form.name.trim() || undefined,
    templateId: form.templateId,
    listIds: form.listIds,
    excludeListIds: form.excludeListIds.filter((id) => !form.listIds.includes(id)),
    excludeEmails: excludedEmails(form.excludeText).emails,
    purpose: form.purpose || 'notice',
    from: form.from,
    fromName: form.fromName.trim() || null,
    replyTo: form.replyTo.trim() || null,
    skipPriorRecipients: form.skipPrior,
    transactionalConfirmed: form.transactional,
    timezone: form.timezone,
  };
}

/**
 * What the preview depends on. The transactional tick and the mail type are left out: the counts do not depend on
 * them (the tick only removes a warning the screen drops itself), so choosing them does not throw away a fresh preview.
 */
export function previewKey(form: BulkForm): string {
  const { transactionalConfirmed: _tick, purpose: _purpose, ...rest } = toSendInput(form);
  return JSON.stringify(rest);
}

/** The preview's warnings as the screen shows them now (the transactional warning goes once the box is ticked). */
export function shownWarnings(preview: SendPreview, form: BulkForm): SendPreview['warnings'] {
  return preview.warnings.filter((w) => !(w === 'transactional_required' && form.transactional));
}

/**
 * Cloudflare Workers Free delivers only to verified addresses, so a bulk send cannot go out (B1): the account's
 * plan as last read, or the preview's own finding when the saved reading is older.
 */
export function bulkBlockedByPlan(settings: Settings, preview: SendPreview | null): boolean {
  if (settings.sending.mode !== 'cloudflare') return false;
  return settings.sending.cloudflareLimit?.recipientMode === 'verified_only' || (preview?.warnings.includes('cf_paid_required') ?? false);
}

/**
 * Cloudflare mode: the plan (who may receive) is unknown until the account's limits are read. Unknown is not taken
 * as paid: the Worker refuses the send (409 cloudflare_limits_unknown), so the screen asks for a limits refresh.
 */
export function cloudflarePlanUnknown(settings: Settings): boolean {
  return settings.sending.mode === 'cloudflare' && settings.sending.cloudflareLimit?.recipientMode == null;
}

/** What locks bulk sending in Cloudflare mode before any section is checked: Workers Free, or a plan never read. */
export type PlanLock = 'plan' | 'limits_unknown';

export function bulkPlanLock(settings: Settings, preview: SendPreview | null): PlanLock | null {
  if (bulkBlockedByPlan(settings, preview)) return 'plan';
  return cloudflarePlanUnknown(settings) ? 'limits_unknown' : null;
}

/**
 * Cloudflare mode needs a bound before a bulk send: my cap, or else Cloudflare's daily limit as last read. Only
 * with neither does the Worker refuse (409 cap_unset), so only then does the screen ask for a cap.
 */
export function cloudflareCapUnset(settings: Settings): boolean {
  const s = settings.sending;
  return s.mode === 'cloudflare' && s.cloudflareCap === null && s.cloudflareLimit?.daily == null;
}

/** "UTC" / "UTC+9": a zone's offset at an instant, short enough for a button. */
export function shortZone(timeZone: string, at: Date): string {
  const m = zoneOffsetMinutes(timeZone, at);
  if (m === 0) return 'UTC';
  const a = Math.abs(m);
  return `UTC${m < 0 ? '-' : '+'}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, '0')}` : ''}`;
}

/** Whether a wall clock in `timeZone` reads differently from this computer's at that instant (show the zone then). */
export function zoneDiffers(timeZone: string, at: Date, localZone = Intl.DateTimeFormat().resolvedOptions().timeZone): boolean {
  try {
    return zoneOffsetMinutes(timeZone, at) !== zoneOffsetMinutes(localZone, at);
  } catch {
    return false;
  }
}

/** Sections 2–3 are ready for a preview (template, lists and a usable sender). */
export function canPreview(check: FormCheck): boolean {
  const blocking: FormProblem[] = ['template', 'lists', 'exclude_invalid', 'from', 'from_blocked', 'reply_to'];
  return !Object.values(check.problems).some((ps) => ps?.some((p) => blocking.includes(p)));
}

/** Defaults: the workspace's sender and zone, tomorrow 09:00 for a schedule, prior recipients skipped. */
export function initialForm(
  data: { settings: Settings; senders: SenderOption[]; templates: TemplateSummary[]; lists: ListSummary[] },
  templateId: string | null,
  listId: string | null,
  now = new Date(),
): BulkForm {
  const { sending, workspace } = data.settings;
  const usable = data.senders.filter((s) => s.canSend);
  const sender = usable.find((s) => s.address === sending.defaultFrom) ?? usable[0];
  const tomorrow = toKstParts(new Date(now.getTime() + 24 * 60 * 60 * 1000), workspace.timezone);
  return {
    templateId: templateId && data.templates.some((x) => x.id === templateId) ? templateId : '',
    purpose: '',
    name: '',
    listIds: listId && data.lists.some((l) => l.id === listId) ? [listId] : [],
    excludeListIds: [],
    excludeText: '',
    skipPrior: true,
    from: sender?.address ?? '',
    fromName: sending.defaultFromName ?? sender?.name ?? '',
    replyTo: '',
    transactional: false,
    when: 'now',
    date: tomorrow.date,
    time: '09:00',
    timezone: workspace.timezone,
  };
}
