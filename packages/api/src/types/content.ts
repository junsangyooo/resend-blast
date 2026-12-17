/** "이메일" (Emails): reusable messages made for bulk sends, and images hosted for them. */

export type TemplateKind = 'html' | 'text' | 'studio';

export interface TemplateSummary {
  id: string;
  name: string;
  kind: TemplateKind;
  subject: string;
  updatedAt: string;
  /** Bulk sends that used it. */
  sendCount: number;
}

export interface Template extends TemplateSummary {
  preheader: string;
  /** Final HTML (uploaded, rendered from text, or rendered from the studio spec). */
  html: string;
  text: string;
  /** Studio block spec (packages/core blocks) when kind = 'studio'. */
  spec: unknown | null;
  /** Text-mail body as typed when kind = 'text'. */
  body: string | null;
  signatureId: string | null;
  createdAt: string;
}

export type TemplateInput = Partial<Pick<Template, 'name' | 'kind' | 'subject' | 'preheader' | 'html' | 'text' | 'spec' | 'body' | 'signatureId'>>;

export interface Asset {
  id: string;
  /** Public URL served by the Worker, safe to put in email HTML. */
  url: string;
  contentType: string;
  size: number;
  createdAt: string;
}

/**
 * Something mail can still be made from that shows a hosted image: an email (template), a draft not sent, a bulk send
 * that can still go out, or a signature. `name` is the template, send or signature name, or the draft's subject.
 */
export interface AssetUse {
  kind: 'template' | 'draft' | 'send' | 'signature';
  id: string;
  name: string;
}

/** One image of the library (GET /api/assets, newest first). */
export interface AssetEntry extends Asset {
  /** `usedBy` is not empty: deleting the image breaks those. */
  inUse: boolean;
  /** What shows it: texts that hold the image id as written (the id itself spelled with character references or escapes is not seen). */
  usedBy: AssetUse[];
  /** Uploaded by the calling agent token (an agent deletes only its own). Always false for the app. */
  mine: boolean;
}

/** Hosted image caps (the Worker refuses an upload past them with 429; the library deletes images to make room). */
export const ASSET_LIMITS = { count: 500, totalBytes: 200 * 1024 * 1024, agentPerDay: 50 } as const;
