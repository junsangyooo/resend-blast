/** Email (template) editing state and what goes to the Worker. Pure: no React, no API calls. */
import { TEMPLATE_KINDS, TEMPLATE_LIMITS, type Template, type TemplateInput, type TemplateKind } from '@email-blast/api';
import { migrateSpec, type TemplateSpec } from '@email-blast/core/blocks';
import { findPreheader, setPreheader } from '@email-blast/core/html-map';

export const KINDS = TEMPLATE_KINDS;
export const isKind = (v: string | null): v is TemplateKind => v !== null && (KINDS as readonly string[]).includes(v);

/** The Worker's field caps (characters). */
export const LIMITS = TEMPLATE_LIMITS;

export interface EmailState {
  id: string | null;
  name: string;
  kind: TemplateKind;
  subject: string;
  /** Inbox preview line. Text mail has none. */
  preheader: string;
  /** html kind: the uploaded document (sanitized). */
  html: string;
  /** text kind: the typed body. */
  body: string;
  /** text kind: signature under the body (null: none). */
  signatureId: string | null;
  /** studio kind: the block spec. */
  spec: TemplateSpec | null;
}

export function blankEmail(kind: TemplateKind): EmailState {
  return { id: null, name: '', kind, subject: '', preheader: '', html: '', body: '', signatureId: null, spec: null };
}

export function fromTemplate(t: Template): EmailState {
  return {
    id: t.id,
    name: t.name,
    kind: t.kind,
    subject: t.subject,
    preheader: t.kind === 'html' ? (findPreheader(bodyPart(t.html).body)?.text ?? t.preheader) : t.preheader,
    html: t.kind === 'html' ? t.html : '',
    body: t.body ?? '',
    signatureId: t.signatureId,
    spec: t.kind === 'studio' && t.spec ? migrateSpec(t.spec) : null,
  };
}

/** Split a document at the end of its `<body>` tag, so a new preheader lands inside the body (not before the doctype). */
function bodyPart(html: string): { head: string; body: string } {
  const m = /<body\b[^>]*>/i.exec(html);
  if (!m) return { head: '', body: html };
  const at = m.index + m[0].length;
  return { head: html.slice(0, at), body: html.slice(at) };
}

/** The HTML with this preheader: the hidden element's text is replaced, or one is added at the top of the body. */
export function withPreheader(html: string, text: string): string {
  const { head, body } = bodyPart(html);
  return head + setPreheader(body, text);
}

/** PUT/POST body. The Worker renders text and studio mail; uploaded HTML carries its preheader itself. */
export function toInput(s: EmailState, fallbackName: string): TemplateInput {
  const name = s.name.trim() || s.subject.trim() || fallbackName;
  const base = { name: name.slice(0, LIMITS.name), kind: s.kind, subject: s.subject };
  if (s.kind === 'html') return { ...base, preheader: s.preheader, html: withPreheader(s.html, s.preheader) };
  if (s.kind === 'text') return { ...base, preheader: '', body: s.body, signatureId: s.signatureId };
  return { ...base, preheader: s.preheader, spec: s.spec };
}

export type EmailProblem = 'subject_missing' | 'content_missing' | 'too_long';

export function checkEmail(s: EmailState): EmailProblem[] {
  const out: EmailProblem[] = [];
  if (!s.subject.trim()) out.push('subject_missing');
  const empty = s.kind === 'html' ? !s.html.trim() : s.kind === 'text' ? !s.body.trim() : !s.spec?.blocks.length;
  if (empty) out.push('content_missing');
  if (s.subject.length > LIMITS.subject || s.preheader.length > LIMITS.preheader || s.html.length > LIMITS.html || s.body.length > LIMITS.body) {
    out.push('too_long');
  }
  return out;
}

