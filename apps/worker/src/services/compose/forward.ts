/**
 * A forward always attaches the original as an .eml file (services/compose.ts). The approval lists that file with
 * the same name the send gives it, so what is approved names what goes out.
 */
export const FORWARD_FILE_TYPE = 'message/rfc822';

export function forwardFileName(subject: string): string {
  const name = subject.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim().slice(0, 100) || 'message';
  return `${name}.eml`;
}

/** Bytes as the channel cards show them (B, KB, MB). */
export function byteSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
