/** Small helpers the task prompts share. */

/** Email and instruction text goes inside tags; this keeps a message from closing or opening one of ours. */
export function untag(text: string): string {
  return text.replace(/<\s*\/?\s*(email|thread|instruction|draft|signature)\b/gi, (m) => m.replace('<', '‹'));
}

/** A model sometimes wraps plain text in a code fence anyway. */
export function unfence(text: string): string {
  const m = /^\s*```[a-z]*\s*\n([\s\S]*?)\n```\s*$/i.exec(text);
  return (m ? m[1]! : text).trim();
}

export function attr(value: string | null | undefined): string {
  return (value ?? '').replace(/[\r\n"]+/g, ' ').trim().slice(0, 300);
}

export const LANGUAGE_NAME = { ko: 'Korean', en: 'English' } as const;
