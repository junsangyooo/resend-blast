import { describe, expect, it } from 'vitest';
import type { Template } from '@email-blast/api';
import { findPreheader } from '@email-blast/core/html-map';
import { blankEmail, checkEmail, fromTemplate, toInput, withPreheader } from './model';

const doc = '<!DOCTYPE html><html><head><title>t</title></head><body><p>Hi</p></body></html>';

describe('preheader in uploaded HTML', () => {
  it('goes inside the body, and replaces itself on the next save', () => {
    const once = withPreheader(doc, 'First line');
    expect(once.indexOf('First line')).toBeGreaterThan(once.indexOf('<body>'));
    expect(once.startsWith('<!DOCTYPE html>')).toBe(true);
    const twice = withPreheader(once, 'Second line');
    expect(twice).not.toContain('First line');
    expect(findPreheader(twice)?.text).toBe('Second line');
  });

  it('round-trips through the stored template', () => {
    const input = toInput({ ...blankEmail('html'), subject: 'S', html: doc, preheader: 'Inbox line' }, 'Untitled');
    const t = { id: 'tpl-1', kind: 'html', name: input.name, subject: 'S', preheader: '', html: input.html, body: null, signatureId: null, spec: null } as unknown as Template;
    expect(fromTemplate(t).preheader).toBe('Inbox line');
  });
});

describe('toInput', () => {
  it('sends only what each kind uses, with a fallback name', () => {
    const text = toInput({ ...blankEmail('text'), subject: 'News', body: 'Hello', signatureId: 'sig-1', preheader: 'ignored' }, 'Untitled');
    expect(text).toEqual({ name: 'News', kind: 'text', subject: 'News', preheader: '', body: 'Hello', signatureId: 'sig-1' });
    expect(toInput(blankEmail('studio'), 'Untitled').name).toBe('Untitled');
  });
});

describe('checkEmail', () => {
  it('needs a subject and content', () => {
    expect(checkEmail(blankEmail('text'))).toEqual(['subject_missing', 'content_missing']);
    expect(checkEmail({ ...blankEmail('text'), subject: 'S', body: 'B' })).toEqual([]);
    expect(checkEmail({ ...blankEmail('html'), subject: 'x'.repeat(501), html: doc })).toEqual(['too_long']);
  });
});
