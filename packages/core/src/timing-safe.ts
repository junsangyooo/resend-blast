/**
 * Compare two secrets (tokens, signatures, webhook secrets) in time that does not depend on where they differ.
 * Plain JavaScript, so the same code runs in the Worker, the host and Node. Only the length can show.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
