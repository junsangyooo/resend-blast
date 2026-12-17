/** Types of the email-drafting prompt (ai/prompt.ts), used by @email-blast/ai's draft-email task. */
export type ChatMessage = { role: "user" | "assistant"; content: string };
export type ImageRef = { url: string; filename: string };
export type ComposeMode = "spec" | "html";
