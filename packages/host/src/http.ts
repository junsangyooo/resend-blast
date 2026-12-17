import { ApiError, errorBody, type ApiErrorCode, type ApiErrorDetail, type AlertCode } from '@email-blast/api';
import { CloudflareError } from '@email-blast/cloudflare';

/** Same error shape as the Worker, so screens handle both alike. */
export class HostError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503,
    readonly alert?: AlertCode,
    /** More about the error, when a screen acts on it (ApiErrorDetail). */
    readonly detail?: ApiErrorDetail,
  ) {
    super(message);
  }
}

/** The usual two, named like the Worker's helpers (apps/worker/src/lib/http.ts). */
export const invalid = (message: string, alert?: AlertCode) => new HostError('invalid', message, 400, alert);
export const notConfigured = (message: string, alert?: AlertCode) => new HostError('not_configured', message, 409, alert);

export function hostErrorResponse(err: HostError): Response {
  return Response.json(errorBody(err.code, err.message, err.alert, err.detail), { status: err.status });
}

/** Contract error for a Cloudflare failure (screens show the alert phrase; the message is for diagnostics). */
export function cloudflareHostError(e: CloudflareError): HostError {
  const msg = `Cloudflare: ${e.diagnostic}`;
  switch (e.kind) {
    case 'forbidden':
    case 'unauthorized':
    case 'wrong_token_type':
      return new HostError('upstream', msg, 502, 'cf_permission');
    case 'throttled':
      return new HostError('rate_limited', msg, 429);
    case 'network':
      return new HostError('upstream', msg, 502, 'offline');
    case 'mx_conflict':
      return new HostError('conflict', msg, 409, 'cf_mx_external');
    case 'not_found':
      return new HostError('not_found', msg, 404);
    default:
      return new HostError('upstream', msg, 502);
  }
}

/** Contract error for a failed call to the customer's Worker. */
export function workerHostError(e: ApiError): HostError {
  if (e.code === 'network') return new HostError('upstream', `Worker unreachable: ${e.message}`, 502, 'offline');
  const status = (e.status && [400, 401, 403, 404, 409, 422, 429, 500, 502, 503].includes(e.status) ? e.status : 502) as HostError['status'];
  return new HostError(e.code, `Worker: ${e.message}`, status, e.alert ?? undefined);
}

/** The app's one onError (app.ts): Cloudflare and Worker failures keep their code and status, anything else is 500. */
export function toHostError(err: unknown): HostError {
  if (err instanceof HostError) return err;
  if (err instanceof CloudflareError) return cloudflareHostError(err);
  if (err instanceof ApiError) return workerHostError(err);
  console.error('host error', err);
  return new HostError('internal', 'Internal error', 500);
}

export async function readBody<T>(req: { json(): Promise<unknown> }): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw invalid('Body must be JSON');
  }
}

/** Stream NDJSON events from an async generator (setup provisioning, chat). */
export function ndjson<T>(events: AsyncIterable<T>): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const e of events) controller.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        controller.enqueue(enc.encode(`${JSON.stringify({ type: 'error', message })}\n`));
      } finally {
        controller.close();
      }
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' } });
}

export async function readJsonState<T>(store: { get(k: string): Promise<string | null> }, key: string): Promise<T | null> {
  const raw = await store.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
