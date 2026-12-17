import type { Context } from 'hono';
import { errorBody, type AlertCode, type ApiErrorCode, type ApiErrorDetail } from '@email-blast/api';

/** Throw from any route or service; app.onError turns it into the contract's JSON error body. */
export class HttpError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503 | 504,
    readonly alert?: AlertCode,
    readonly detail?: ApiErrorDetail,
  ) {
    super(message);
  }
}

export const invalid = (message: string) => new HttpError('invalid', message, 400);
export const notFound = (what: string) => new HttpError('not_found', `${what} not found`, 404);
export const conflict = (message: string) => new HttpError('conflict', message, 409);
export const notConfigured = (message: string, alert?: AlertCode) => new HttpError('not_configured', message, 409, alert);
export const upstream = (message: string, alert?: AlertCode) => new HttpError('upstream', message, 502, alert);

export function errorResponse(err: HttpError): Response {
  return Response.json(errorBody(err.code, err.message, err.alert, err.detail), { status: err.status });
}

/** Parse a JSON body or fail with 400. */
export async function readJson<T>(c: Context): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw invalid('Body must be JSON');
  }
}

export function bool(v: string | undefined): boolean | undefined {
  if (v === undefined || v === '') return undefined;
  return v === '1' || v === 'true';
}

export function int(v: string | undefined, fallback: number, max: number): number {
  const n = v === undefined ? fallback : Number(v);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), max);
}

export { isEmail } from '@email-blast/core/recipients';

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
