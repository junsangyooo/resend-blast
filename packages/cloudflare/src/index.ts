/** Cloudflare REST client for setup and domain management (runs in the host, never in the Worker or a screen). */
export { API_BASE, createCloudflare, type Cloudflare, type CloudflareOptions, type Envelope, type Query, type RequestOptions, type ResultInfo } from './client.ts';
export { CloudflareError, classify, isCloudflareError, type CloudflareErrorKind, type CloudflareMessage } from './errors.ts';
export * from './accounts.ts';
export * from './permissions.ts';
export * from './d1.ts';
export * from './r2.ts';
export * from './workers.ts';
export * from './email-routing.ts';
export * from './email-sending.ts';
export * from './dns.ts';
