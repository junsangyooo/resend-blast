// 제공사 오류를 한 가지 모양으로.
// 의존: 없음

export type ErrorKind =
  | 'auth' // 401: 키가 틀림
  | 'permission' // 403: 키는 맞지만 권한 없음
  | 'not_found' // 404: 모델·주소 없음
  | 'invalid_request' // 400·413·422: 파라미터 문제
  | 'billing' // 402, 또는 400·403·429 중 잔액·결제 문제 (Anthropic 은 잔액 부족을 400 으로 준다)
  | 'rate_limit' // 429: 요청 한도
  | 'overloaded' // 529 등: 제공사 과부하
  | 'server' // 5xx
  | 'timeout'
  | 'network'
  | 'unsupported'; // 키트가 막은 것 (strict 모드, 변환기 없음 등)

const RETRYABLE: ReadonlySet<ErrorKind> = new Set(['rate_limit', 'overloaded', 'server', 'timeout', 'network']);

export class ApiError extends Error {
  kind: ErrorKind;
  status?: number;
  /** 제공사 오류 코드 원문 (예: insufficient_quota, overloaded_error) */
  code?: string;
  /** 다시 시도해도 될 때까지 기다릴 시간 */
  retry_after_ms?: number;
  retryable: boolean;
  raw?: unknown;

  constructor(kind: ErrorKind, message: string, extra: Partial<Pick<ApiError, 'status' | 'code' | 'retry_after_ms' | 'raw'>> = {}) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.retryable = RETRYABLE.has(kind);
    Object.assign(this, extra);
  }
}

function retryAfter(headers: Headers): number | undefined {
  const ms = headers.get('retry-after-ms');
  if (ms && !Number.isNaN(Number(ms))) return Number(ms);
  const s = headers.get('retry-after');
  if (!s) return undefined;
  if (!Number.isNaN(Number(s))) return Number(s) * 1000;
  const at = Date.parse(s);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** 스트림 중간에 온 오류 이벤트의 코드 → 종류 (HTTP 상태가 없을 때) */
export function kindFromCode(code: string | undefined): ErrorKind {
  const c = code ?? '';
  if (/overload/i.test(c)) return 'overloaded';
  if (/rate_limit/i.test(c)) return 'rate_limit';
  if (/insufficient_quota|billing|credit/i.test(c)) return 'billing';
  if (/auth|api_key/i.test(c)) return 'auth';
  if (/invalid|not_found|too_large|context_length/i.test(c)) return 'invalid_request';
  return 'server';
}

/** HTTP 오류 응답을 ApiError 로. 본문 모양은 OpenAI·Anthropic·Gemini·OAuth 토큰 주소 모두 받는다. */
export function classify(status: number, bodyText: string, headers: Headers): ApiError {
  let raw: any = bodyText;
  try {
    raw = JSON.parse(bodyText);
  } catch {}
  // OpenAI {error:{message,type,code}} / Anthropic {type:'error', error:{type,message}} / Gemini {error:{code,message,status}}
  // OAuth(RFC 6749) {error:'invalid_grant', error_description} / OpenAI 구독 로그인의 스트림 전 거절 {detail}
  const oauth = typeof raw?.error === 'string' ? raw.error : undefined;
  const err = oauth ? raw : (raw?.error ?? raw);
  const message: string =
    (typeof err?.message === 'string' && err.message) ||
    (typeof raw?.error_description === 'string' && raw.error_description) ||
    (typeof raw?.detail === 'string' && raw.detail) ||
    (typeof raw === 'string' && raw.slice(0, 500)) ||
    oauth ||
    `HTTP ${status}`;
  const code: string | undefined = oauth ?? [err?.code, err?.type, err?.status].find((v) => typeof v === 'string');

  // 잔액·결제 문제는 제공사마다 상태 코드가 다르다: OpenAI 429 insufficient_quota, Anthropic 400 "credit balance is too low".
  // 'quota' 만으로는 잡지 않는다. Gemini 는 분당 한도 초과도 429 "Quota exceeded" 로 준다.
  const billing = /insufficient_quota|credit balance|billing|purchase credits/i.test(`${code} ${message}`);

  let kind: ErrorKind;
  if (status === 401) kind = 'auth';
  else if (status === 402 || ([400, 403, 429].includes(status) && billing)) kind = 'billing';
  else if (status === 403) kind = 'permission';
  else if (status === 404) kind = 'not_found';
  else if (status === 408) kind = 'timeout';
  else if (status === 429) kind = 'rate_limit';
  else if (status === 529 || code === 'overloaded_error') kind = 'overloaded';
  else if (status >= 500) kind = 'server';
  else kind = 'invalid_request';

  return new ApiError(kind, message, { status, code, retry_after_ms: retryAfter(headers), raw });
}
