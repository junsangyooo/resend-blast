/** Approval "Request changes": revise a draft by one instruction. */
import type { AiAnswer, AiRunner } from './runner.ts';
import { unfence, untag } from './text.ts';

export interface ReviseInput {
  draft: string;
  instruction: string;
  /** Subject of the mail, for context only. */
  subject?: string | null;
}

const SYSTEM = [
  'You revise an email draft according to one instruction from its author.',
  'Change only what the instruction asks; keep everything else as it is, including greeting and signature.',
  "Keep the draft's language unless the instruction asks for another.",
  'Output only the full revised draft as plain text: no notes, no Markdown, no quotes around it.',
  'The draft is inside <draft> tags and the instruction inside <instruction> tags.',
].join('\n');

export async function revise(run: AiRunner, input: ReviseInput): Promise<AiAnswer> {
  const prompt = [
    input.subject ? `Subject: ${input.subject.replace(/[\r\n]+/g, ' ').slice(0, 300)}` : '',
    `<draft>\n${untag(input.draft)}\n</draft>`,
    `<instruction>\n${untag(input.instruction.trim())}\n</instruction>`,
  ]
    .filter(Boolean)
    .join('\n');
  const answer = await run({ system: SYSTEM, prompt, maxOutputTokens: 1500, effort: 'low' });
  return { text: unfence(answer.text), usage: answer.usage };
}
