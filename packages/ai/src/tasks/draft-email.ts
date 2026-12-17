/**
 * F40: draft an email from a brief. Studio emails come back as a block spec (TemplateSpec) checked by
 * packages/core's validateSpec; text emails as a subject and a plain-text body. One retry with the format
 * errors when the first answer has the wrong shape (the legacy studio's behavior).
 */
import type { AiUsageReport } from '@email-blast/api';
import type { TemplateSpec } from '@email-blast/core/blocks';
import type { InlineColors } from '@email-blast/core/brand';
import type { ChatMessage, ImageRef } from '@email-blast/core/ai/types';
import { buildSystemPrompt, buildTurnPrompt } from '@email-blast/core/ai/prompt';
import { validateSpec } from '@email-blast/core/ai/spec-validate';
import { commentaryBefore, extractFenced } from '@email-blast/core/ai/extract';
import { AiTaskError, toAiTaskError } from './errors.ts';
import { addUsage, type AiRunner } from './runner.ts';

export interface DraftEmailInput {
  kind: 'studio' | 'text';
  /** This turn's request. */
  brief: string;
  /** Earlier turns: the person's requests and the model's previous answers. */
  history?: ChatMessage[];
  /** The email being edited: a TemplateSpec (studio) or { subject, text } (text). */
  previous?: unknown;
  /** Company name for the prompt; the palette that inline colors may use (brand.email.colors). */
  brand: { companyName: string; colors: InlineColors };
  /** Hosted images the model may place (studio). */
  imageUrls?: ImageRef[];
}

export type DraftEmailOutput =
  | { kind: 'studio'; spec: TemplateSpec; note: string; usage: AiUsageReport }
  | { kind: 'text'; subject: string; text: string; note: string; usage: AiUsageReport };

type Parsed<T> = { ok: true; value: T } | { ok: false; errors: string[] };

function parseJsonBlock(text: string): Parsed<unknown> {
  const raw = extractFenced(text, 'json');
  if (!raw) return { ok: false, errors: ['Put the whole result in one ```json code block'] };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (e) {
    return { ok: false, errors: [`JSON parse error: ${e instanceof Error ? e.message : String(e)}`] };
  }
}

function parseStudio(text: string, colors: InlineColors): Parsed<TemplateSpec> {
  const json = parseJsonBlock(text);
  if (!json.ok) return json;
  const v = validateSpec(json.value, colors);
  return v.ok ? { ok: true, value: v.spec } : { ok: false, errors: v.errors };
}

function parseText(text: string): Parsed<{ subject: string; text: string }> {
  const json = parseJsonBlock(text);
  if (!json.ok) return json;
  const o = json.value as { subject?: unknown; text?: unknown } | null;
  const subject = typeof o?.subject === 'string' ? o.subject.replace(/[\r\n]+/g, ' ').trim() : '';
  const body = typeof o?.text === 'string' ? o.text.trim() : '';
  const errors = [...(subject ? [] : ['subject: non-empty string required']), ...(body ? [] : ['text: non-empty string required'])];
  if (subject.length > 998) errors.push('subject: at most 998 characters');
  return errors.length ? { ok: false, errors } : { ok: true, value: { subject, text: body } };
}

function textSystem(companyName: string): string {
  return [
    `You write plain-text emails for ${companyName || 'the sender'}, like a person writing in a mail app.`,
    'Write in the language of the request. No HTML, no Markdown; links as bare URLs; short paragraphs.',
    'Keep personalization tokens such as {{name}}, {{firstName}} or {{name|default}} exactly as written. Do not add an unsubscribe line.',
    'When a current email is given, change only what the request asks and keep the rest word for word.',
    'Output: 1-3 sentences about what you did, then exactly one ```json code block with {"subject": string, "text": string}. Nothing after the block.',
  ].join('\n');
}

function textPrompt(input: DraftEmailInput): string {
  const parts: string[] = [];
  for (const m of input.history ?? []) parts.push(`${m.role === 'user' ? 'Request' : 'Answer'}: ${m.content}`);
  if (input.previous !== undefined && input.previous !== null) parts.push('Current email:', '```json', JSON.stringify(input.previous), '```');
  parts.push('Request:', input.brief);
  return parts.join('\n');
}

export async function draftEmail(run: AiRunner, input: DraftEmailInput): Promise<DraftEmailOutput> {
  const studio = input.kind === 'studio';
  const system = studio ? buildSystemPrompt('spec', { identity: { companyName: input.brand.companyName } }) : textSystem(input.brand.companyName);
  const prompt = studio
    ? buildTurnPrompt({
        mode: 'spec',
        messages: [...(input.history ?? []), { role: 'user', content: input.brief }],
        current: input.previous ?? null,
        imageUrls: input.imageUrls ?? [],
      })
    : textPrompt(input);
  const maxOutputTokens = studio ? 12_000 : 4_000;

  let answer = await run({ system, prompt, maxOutputTokens });
  let usage = answer.usage;
  const parse = (text: string) => (studio ? parseStudio(text, input.brand.colors) : parseText(text));
  let parsed: Parsed<TemplateSpec | { subject: string; text: string }> = parse(answer.text);
  if (!parsed.ok) {
    const fix = `${prompt}\n\n[Format errors in your previous answer. Answer the same request again, fixing these and following the output format exactly]\n${parsed.errors.join('\n')}`;
    try {
      answer = await run({ system, prompt: fix, maxOutputTokens });
    } catch (e) {
      // Keep the first call's spend on the error so the caller can still record it.
      const err = toAiTaskError(e, usage.via);
      throw new AiTaskError(err.alert, err.message, err.retryable, err.usage ? addUsage(usage, err.usage) : usage);
    }
    usage = addUsage(usage, answer.usage);
    parsed = parse(answer.text);
  }
  if (!parsed.ok) throw new AiTaskError('ai_format', `Answer did not match the email format: ${parsed.errors.slice(0, 5).join('; ')}`, true, usage);
  const note = commentaryBefore(answer.text);
  if (studio) return { kind: 'studio', spec: parsed.value as TemplateSpec, note, usage };
  const t = parsed.value as { subject: string; text: string };
  return { kind: 'text', subject: t.subject, text: t.text, note, usage };
}
