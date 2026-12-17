import { describe, expect, it } from 'vitest';
import type { TemplateSpec } from '@email-blast/core/blocks';
import { emptyHistory, redo, undo, type History } from '@email-blast/core/studio-history';
import { aiTurns, applyAi, editField, MAX_TURN_CHARS, MAX_TURNS, moveBlock, removeBlock, step, type ChatTurn, type StudioDoc } from './studioDoc';

const spec = (blocks: TemplateSpec['blocks']): TemplateSpec => ({ subject: '', preheader: '', showLogo: true, showFooter: true, blocks });
const doc = (blocks: TemplateSpec['blocks'], subject = 'Hello', preheader = ''): StudioDoc => ({ spec: spec(blocks), subject, preheader });
const start = doc([
  { id: 'h', type: 'heading', text: 'Title' },
  { id: 't', type: 'text', text: 'Body' },
  { id: 'b', type: 'button', label: 'Go', url: 'https://example.com' },
]);
const textOf = (d: StudioDoc, id: string) => (d.spec.blocks.find((b) => b.id === id) as { text?: string } | undefined)?.text;

describe('studio history', () => {
  it('merges typing in one block into one undo step', () => {
    let h: History<StudioDoc> = emptyHistory();
    const a = editField(start, 'h:text', 'Titl');
    h = step(h, 'hand', 'b:h', start, a);
    const b = editField(a, 'h:text', 'Tit');
    h = step(h, 'hand', 'b:h', a, b);
    expect(h.past).toHaveLength(1);
    const r = undo(h)!;
    expect(r.state).toBe(start);
    expect(redo(r.history)!.state).toBe(b);
  });

  it('keeps edits to different blocks as separate steps', () => {
    let h: History<StudioDoc> = emptyHistory();
    const a = editField(start, 'h:text', 'New title');
    h = step(h, 'hand', 'b:h', start, a);
    const b = editField(a, 't:text', 'New body');
    h = step(h, 'hand', 'b:t', a, b);
    expect(h.past).toHaveLength(2);
    const once = undo(h)!;
    expect(textOf(once.state, 'h')).toBe('New title');
    expect(textOf(once.state, 't')).toBe('Body');
  });

  it('makes an AI answer one step and keeps hand edits made while it worked', () => {
    let h: History<StudioDoc> = emptyHistory();
    const base = start;
    // Typed into the text block while the AI was answering.
    const typed = editField(base, 't:text', 'Typed meanwhile');
    h = step(h, 'hand', 'b:t', base, typed);
    const answer = spec([
      { id: 'h', type: 'heading', text: 'AI title' },
      { id: 't', type: 'text', text: 'Body' },
      { id: 'b', type: 'button', label: 'Go', url: 'https://example.com' },
    ]);
    const { doc: after, changed } = applyAi(base, answer, typed);
    expect(textOf(after, 'h')).toBe('AI title');
    expect(textOf(after, 't')).toBe('Typed meanwhile');
    expect(changed).toEqual(['h']);
    h = step(h, 'ai', 'ai', typed, after);
    expect(h.past).toHaveLength(2);
    const back = undo(h)!;
    expect(back.state).toBe(typed);
    expect(redo(back.history)!.state).toBe(after);
  });

  it('does not record a change that changed nothing', () => {
    const h = step(emptyHistory<StudioDoc>(), 'other', 'move:h', start, moveBlock(start, 'h', -1));
    expect(h.past).toHaveLength(0);
  });

  it('a new change clears redo', () => {
    let h: History<StudioDoc> = emptyHistory();
    const a = removeBlock(start, 'b');
    h = step(h, 'other', 'remove:b', start, a);
    const r = undo(h)!;
    const moved = moveBlock(r.state, 't', -1);
    const h2 = step(r.history, 'other', 'move:t', r.state, moved);
    expect(h2.future).toHaveLength(0);
    expect(moved.spec.blocks.map((b) => b.id)).toEqual(['t', 'h', 'b']);
  });
});

describe('applyAi subject and preheader', () => {
  it('takes the AI subject only when the AI changed it', () => {
    const base = doc([{ id: 'h', type: 'heading', text: 'T' }], 'Sent subject', 'Sent preheader');
    const current = { ...base, subject: 'Typed subject' };
    const same = applyAi(base, { ...spec([{ id: 'h', type: 'heading', text: 'T' }]), subject: 'Sent subject', preheader: 'Sent preheader' }, current);
    expect(same.doc.subject).toBe('Typed subject');
    expect(same.doc.preheader).toBe('Sent preheader');
    const changed = applyAi(base, { ...spec([{ id: 'h', type: 'heading', text: 'T' }]), subject: 'AI subject', preheader: 'AI preheader' }, current);
    expect(changed.doc.subject).toBe('AI subject');
    expect(changed.doc.preheader).toBe('AI preheader');
  });
});

describe('aiTurns', () => {
  it('ends with the request and keeps within the host limits', () => {
    const chat: ChatTurn[] = Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `turn ${i}` }));
    const turns = aiTurns(chat, 'x'.repeat(MAX_TURN_CHARS + 50));
    expect(turns.length).toBeLessThanOrEqual(MAX_TURNS);
    expect(turns[0]!.role).toBe('user');
    expect(turns.at(-1)!.role).toBe('user');
    expect(turns.at(-1)!.content).toHaveLength(MAX_TURN_CHARS);
  });
});

describe('block edits', () => {
  it('moves within bounds only and removes by id', () => {
    expect(moveBlock(start, 'h', -1)).toBe(start);
    expect(moveBlock(start, 'b', 1)).toBe(start);
    expect(moveBlock(start, 'h', 1).spec.blocks.map((b) => b.id)).toEqual(['t', 'h', 'b']);
    expect(removeBlock(start, 't').spec.blocks.map((b) => b.id)).toEqual(['h', 'b']);
  });

  it('edits nested fields by path', () => {
    const d = editField(start, 'b:url', 'https://example.org/join');
    expect((d.spec.blocks[2] as { url: string }).url).toBe('https://example.org/join');
    expect(start.spec.blocks[2]).toMatchObject({ url: 'https://example.com' });
  });
});
