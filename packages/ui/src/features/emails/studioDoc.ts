/**
 * AI studio state (pure): the email being built (spec + subject + preheader), the conversation sent to the
 * AI, and how an AI answer lands on top of edits made while it was working. Undo/redo is core's
 * studio-history: hand edits merge per unit, an AI answer is one step.
 */
import { AI_LIMITS } from '@email-blast/api';
import { migrateSpec, type TemplateSpec } from '@email-blast/core/blocks';
import { changedBlockIds, mergeAiResult, setBlockField } from '@email-blast/core/spec-edit';
import { record, type Entry, type History } from '@email-blast/core/studio-history';

export interface StudioDoc {
  spec: TemplateSpec;
  subject: string;
  preheader: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  /** assistant: blocks the answer changed. */
  changed?: number;
}

/** Host limits for /host/ai/draft-email. */
export const MAX_TURNS = AI_LIMITS.turns;
export const MAX_TURN_CHARS = AI_LIMITS.turnChars;

export const EMPTY_SPEC: TemplateSpec = { subject: '', preheader: '', showLogo: true, showFooter: true, blocks: [] };

/** The spec the AI and the renderer see: the editor's subject and preheader are the ones that count. */
export function fullSpec(d: StudioDoc): TemplateSpec {
  return { ...d.spec, subject: d.subject, preheader: d.preheader };
}

/** The turns to send: earlier turns (newest kept when over the limit) plus this request, each within the size limit. */
export function aiTurns(chat: ChatTurn[], request: string): { role: 'user' | 'assistant'; content: string }[] {
  const turns = [...chat.map(({ role, content }) => ({ role, content })), { role: 'user' as const, content: request }];
  const kept = turns.slice(-MAX_TURNS);
  // The first kept turn must be the person's (a conversation never starts with an answer).
  while (kept.length > 1 && kept[0]!.role === 'assistant') kept.shift();
  return kept.map((t) => ({ role: t.role, content: t.content.slice(0, MAX_TURN_CHARS) }));
}

/**
 * Apply an AI answer. `base` is what was sent, `current` is the screen now (hand edits made meanwhile are
 * kept for blocks the AI did not touch). Subject/preheader follow the AI only where it changed them.
 */
export function applyAi(base: StudioDoc, answer: unknown, current: StudioDoc): { doc: StudioDoc; changed: string[] } {
  const ai = migrateSpec(answer as TemplateSpec);
  const spec = mergeAiResult(fullSpec(base), ai, fullSpec(current));
  const doc: StudioDoc = {
    spec,
    subject: ai.subject !== undefined && ai.subject !== base.subject ? ai.subject : current.subject,
    preheader: (ai.preheader ?? '') !== base.preheader ? (ai.preheader ?? '') : current.preheader,
  };
  return { doc, changed: changedBlockIds(current.spec, spec) };
}

/** A typed change to one field of one block (`blockId:path` from the preview's data-eb-f). */
export function editField(d: StudioDoc, target: string, value: string): StudioDoc {
  const at = target.indexOf(':');
  return { ...d, spec: setBlockField(d.spec, target.slice(0, at), target.slice(at + 1), value) };
}

/** Move a block up or down, or remove it. */
export function moveBlock(d: StudioDoc, blockId: string, by: -1 | 1): StudioDoc {
  const blocks = [...d.spec.blocks];
  const i = blocks.findIndex((b) => b.id === blockId);
  const j = i + by;
  if (i < 0 || j < 0 || j >= blocks.length) return d;
  [blocks[i], blocks[j]] = [blocks[j]!, blocks[i]!];
  return { ...d, spec: { ...d.spec, blocks } };
}

export function removeBlock(d: StudioDoc, blockId: string): StudioDoc {
  return { ...d, spec: { ...d.spec, blocks: d.spec.blocks.filter((b) => b.id !== blockId) } };
}

/** Record a change in the undo history (hand edits to the same unit merge into one step). */
export function step(h: History<StudioDoc>, kind: Entry<StudioDoc>['kind'], unit: string, before: StudioDoc, after: StudioDoc): History<StudioDoc> {
  return before === after ? h : record(h, { kind, unit, before, after });
}
