// 공통 요청 → 제공사 요청. 설정 해석(모델이 받는지, 범위, effort 낮추기)이 모두 여기서 일어난다.
//   prepare()  보내지 않고 만들기만 (주소·헤더·본문·경고). 시험과 디버깅용
//   chat()     한 번에 받기
//   stream()   조각으로 받기 (마지막에 done 이벤트로 전체 결과)
// 의존: ./core/*, ./generated/catalog.ts, ./generated/settings.ts, ./generated/adapters.ts

import { lowerEffort, type Effort, type FieldMap, type LoginMethod, type ModelCard, type ProtocolSpec, type ProviderCard, type ProviderProtocol } from './core/catalog.ts';
import { ApiError } from './core/errors.ts';
import { joinUrl, send } from './core/http.ts';
import { deepMerge, deletePath, getPath, setPath, type Json } from './core/merge.ts';
import { readSse } from './core/sse.ts';
import type { ChatAdapter, ChatEvent, ChatRequest, ChatResult, Connection, Prepared, Warning } from './core/types.ts';
import { catalog } from './generated/catalog.ts';
import { CHAT_SETTINGS } from './generated/settings.ts';
import { chatAdapters } from './generated/adapters.ts';

// ───────────────────────── 찾기

export function getProvider(conn: Connection): ProviderCard {
  const p = conn.provider_card ?? catalog.providers[conn.provider];
  if (!p) throw new ApiError('unsupported', `카탈로그에 없는 제공사: ${conn.provider}`);
  return p;
}

/** 모델 id 나 별칭으로 모델 카드를 찾는다. 없으면 undefined (모델별 검사 없이 보낸다) */
export function findModel(provider: string, model: string): ModelCard | undefined {
  return catalog.models[`${provider}/${model}`] ?? Object.values(catalog.models).find((m) => m.provider === provider && m.aliases?.includes(model));
}

/** 로그인 방식 id (conn.login) → 토큰으로 부를 때의 사실. id 가 없으면 undefined, 토큰으로 부를 수 없는 방식이면 오류 */
export function getLogin(id: string | undefined): (LoginMethod & { use: NonNullable<LoginMethod['use']> }) | undefined {
  if (!id) return undefined;
  const l = catalog.login[id];
  if (!l?.use) throw new ApiError('unsupported', `토큰으로 부를 수 없는 로그인 방식: ${id}`);
  return l as LoginMethod & { use: NonNullable<LoginMethod['use']> };
}

/** 환경변수 이름들 중 먼저 값이 있는 것 (process 가 없는 런타임이면 undefined) */
export function readEnv(names: string[]): string | undefined {
  const env = (globalThis as any).process?.env as Record<string, string | undefined> | undefined;
  for (const n of names) if (env?.[n]) return env[n];
  return undefined;
}

export interface Picked {
  provider: ProviderCard;
  entry: ProviderProtocol;
  spec: ProtocolSpec;
  adapter: ChatAdapter;
  /** 이 요청에 쓸 API 버전 (버전 헤더가 있는 방식만) */
  api_version?: string;
}

/** 제공사 카드 순서 중 변환기가 있고 모델이 허용하는 첫 통신 방식. 키는 보지 않는다. */
export function pickProtocol(conn: Connection, card?: ModelCard): Picked {
  const provider = getProvider(conn);
  const list = provider.protocols.chat ?? [];
  const want = conn.protocol ?? getLogin(conn.login)?.use.protocol;
  const candidates = want ? list.filter((e) => e.protocol === want) : list;
  const entry = candidates.find((e) => chatAdapters[e.protocol] && (!card?.protocols || card.protocols.includes(e.protocol)));
  if (!entry) throw new ApiError('unsupported', `${provider.id}: 쓸 수 있는 변환기가 없음 (${want ?? (list.map((e) => e.protocol).join(', ') || '대화 방식 없음')})`);
  const spec = catalog.protocols[entry.protocol];
  if (!spec) throw new ApiError('unsupported', `카탈로그에 없는 통신 방식: ${entry.protocol}`);
  const api_version = spec.api_version ? (conn.api_version ?? entry.api_version ?? spec.api_version.default) : undefined;
  return { provider, entry, spec, adapter: chatAdapters[entry.protocol]!, api_version };
}

export interface Route extends Picked {
  base_url: string;
  headers: Record<string, string>;
  query: Record<string, string>;
}

/** 통신 방식에 주소와 인증 헤더를 더한다. onboarding 도 이것을 쓴다. */
export function route(conn: Connection, card?: ModelCard): Route {
  const picked = pickProtocol(conn, card);
  const { provider, entry, spec } = picked;
  const login = getLogin(conn.login);
  // 로그인 토큰은 환경변수에서 찾지 않는다 (API 키를 잘못 쓰지 않게)
  const key = login ? conn.api_key : (conn.api_key ?? readEnv(provider.env));
  const auth = entry.auth ?? spec.auth;
  const headers: Record<string, string> = {};
  const query: Record<string, string> = {};
  if (key) {
    if (auth.header) headers[auth.header] = `${auth.prefix ?? ''}${key}`;
    if (auth.query) query[auth.query] = key;
  } else if (login) {
    throw new ApiError('auth', `접근 토큰 없음: ${login.name} 로그인 토큰을 api_key 로 주기 (login.ts 의 loginConnection)`);
  } else if (provider.env.length) {
    throw new ApiError('auth', `API 키 없음: api_key 를 주거나 환경변수 ${provider.env.join(' / ')} 를 설정`);
  }
  if (spec.api_version) headers[spec.api_version.header] = picked.api_version!;
  Object.assign(headers, spec.headers, provider.headers, conn.headers);
  return { ...picked, base_url: conn.base_url ?? login?.use.base_url ?? entry.base_url, headers, query };
}

/** 실제로 쓰일 추론 단계: 보낸 값(낮춘 뒤), 안 보냈으면 모델 기본값. 모르면 undefined */
export function effectiveEffort(card: ModelCard | undefined, effort: Effort | undefined): Effort | undefined {
  const r = card?.reasoning;
  if (!r) return undefined;
  if (effort === undefined) return r.default;
  if (!r.values) return effort; // 단계 목록을 모르면 보낸 그대로
  if (effort === 'none' && r.values.includes('none')) return 'none';
  // 끌 수 없는 effort 모델의 none 은 가장 낮은 단계로 (request 와 같은 규칙)
  if (r.control === 'effort') return lowerEffort(effort, r.values.filter((v) => v !== 'none')) ?? r.default;
  return effort === 'none' ? r.default : effort;
}

/** 이 방식·이 API 버전·이 모델이 공통 설정 id 를 받는지. request 와 describe 가 같이 쓴다. effort 는 effectiveEffort 값 */
export function checkSetting(spec: ProtocolSpec, card: ModelCard | undefined, api_version: string | undefined, id: string, effort?: Effort): { ok: true; fm: FieldMap } | { ok: false; reason: string } {
  const fm = spec.map[id];
  if (!fm) return { ok: false, reason: `${spec.id} 에 없는 설정` };
  if (fm.versions && api_version && !fm.versions.includes(api_version)) return { ok: false, reason: `API 버전 ${api_version} 에서 받지 않음 (${fm.versions.join(', ')} 만)` };
  const rule = card?.params?.[id];
  if (rule && !rule.supported) return { ok: false, reason: `${card!.id} 가 받지 않음${rule.note ? `: ${rule.note}` : ''}` };
  if (rule?.protocols && !rule.protocols.includes(spec.id)) return { ok: false, reason: `${card!.id} 는 ${rule.protocols.join(', ')} 에서만 받음` };
  const w = rule?.when;
  const levels = card?.reasoning?.values;
  if (w && (!w.protocols || w.protocols.includes(spec.id)) && levels && !w.effort.some((e) => levels.includes(e)))
    return { ok: false, reason: `${card!.id} 는 effort 를 ${w.effort.join('·')} 로 둘 수 없어 받지 않음` };
  if (w && (!w.protocols || w.protocols.includes(spec.id)) && effort !== undefined && !w.effort.includes(effort))
    return { ok: false, reason: `${card!.id}${w.protocols ? ` (${w.protocols.join(', ')})` : ''} 는 effort 가 ${w.effort.join('·')} 일 때만 받음 (지금 ${effort})` };
  return { ok: true, fm };
}

// ───────────────────────── 설정 해석

/** 공통값을 보낼 값으로. value_map 에서 null 이면 undefined(안 보냄) */
function wireValue(fm: FieldMap, value: unknown): unknown {
  if (!fm.value_map) return value;
  const v = fm.value_map[String(value)];
  return v === null ? undefined : (v ?? value);
}

const REASONING = new Set(['effort', 'reasoning_budget', 'reasoning_summary']);

interface Ctx {
  req: ChatRequest;
  spec: ProtocolSpec;
  card?: ModelCard;
  api_version?: string;
  body: Json;
  warnings: Warning[];
  strict: boolean;
}

function warn(ctx: Ctx, w: Warning): void {
  if (ctx.strict && w.code !== 'unknown_model') throw new ApiError('unsupported', `${w.param}: ${w.message}`);
  ctx.warnings.push(w);
}

function drop(ctx: Ctx, param: string, why: string): void {
  warn(ctx, { code: 'dropped', param, message: why, from: (ctx.req as any)[param] });
  delete (ctx.req as any)[param];
}

/** 받으면 필드 지도, 아니면 경고를 남기고 요청에서 뺀 뒤 undefined */
function admit(ctx: Ctx, id: string): FieldMap | undefined {
  const r = checkSetting(ctx.spec, ctx.card, ctx.api_version, id, effectiveEffort(ctx.card, ctx.req.effort));
  if (r.ok) return r.fm;
  drop(ctx, id, r.reason);
  return undefined;
}

function clampNumber(ctx: Ctx, id: string, value: number): number {
  const c = catalog.concepts[id];
  const rule = ctx.card?.params?.[id];
  let min = rule?.min ?? c?.min;
  let max = rule?.max ?? c?.max;
  if (id === 'max_output_tokens' && ctx.card?.limits.output) max = Math.min(max ?? Infinity, ctx.card.limits.output);
  const to = Math.min(Math.max(value, min ?? -Infinity), max ?? Infinity);
  if (to !== value) warn(ctx, { code: 'clamped', param: id, message: `범위 ${min ?? ''}~${max ?? ''} 로 자름`, from: value, to });
  return to;
}

function applySettings(ctx: Ctx): void {
  for (const id of CHAT_SETTINGS) {
    if (REASONING.has(id)) continue;
    let value = (ctx.req as any)[id];
    if (value === undefined) continue;
    const fm = admit(ctx, id);
    if (!fm) continue;
    if (catalog.concepts[id]?.type === 'object') continue; // 도구·출력 형식은 변환기가 모양을 바꿔 넣는다
    if (typeof value === 'number') value = clampNumber(ctx, id, value);
    const wire = wireValue(fm, value);
    if (wire !== undefined) setPath(ctx.body, fm.path, wire);
  }
  // 도구 강제 선택을 막은 모델
  const tc = ctx.req.tool_choice;
  if (tc !== undefined && (tc === 'required' || typeof tc === 'object') && ctx.card?.features?.tool_choice_forced === false) drop(ctx, 'tool_choice', `${ctx.card.id} 는 도구 강제 선택을 받지 않음`);
}

function applyReasoning(ctx: Ctx): void {
  const { req, card, spec } = ctx;
  const r = card?.reasoning;
  let on = false;

  if (req.effort !== undefined || req.reasoning_budget !== undefined) {
    if (!card) {
      // 모르는 모델: 받는다고 보고 그대로
      const fe = req.effort !== undefined ? admit(ctx, 'effort') : undefined;
      if (fe) setPath(ctx.body, fe.path, wireValue(fe, req.effort));
      const fb = req.reasoning_budget !== undefined ? admit(ctx, 'reasoning_budget') : undefined;
      if (fb) setPath(ctx.body, fb.path, req.reasoning_budget);
      on = req.effort !== 'none';
    } else if (!r || r.control === 'always') {
      if (req.effort !== undefined) drop(ctx, 'effort', !r ? `${card.id} 는 추론 설정이 없음` : `${card.id} 는 추론이 항상 켜져 있고 조절할 수 없음`);
      if (req.reasoning_budget !== undefined) drop(ctx, 'reasoning_budget', `${card.id} 는 추론 예산을 받지 않음`);
    } else if (req.effort === 'none' && req.reasoning_budget === undefined && !(r.control === 'effort' && r.values && !r.values.includes('none'))) {
      if (r.values && !r.values.includes('none')) drop(ctx, 'effort', `${card.id} 는 추론을 끌 수 없음`);
      else if (r.off_body) ctx.body = deepMerge(ctx.body, r.off_body);
      else if (admit(ctx, 'effort')) setPath(ctx.body, spec.map.effort!.path, wireValue(spec.map.effort!, 'none'));
    } else if (r.control === 'toggle') {
      if (r.on_body) ctx.body = deepMerge(ctx.body, r.on_body);
      on = true;
    } else if (r.control === 'effort') {
      if (req.reasoning_budget !== undefined) drop(ctx, 'reasoning_budget', `${card.id} 는 단계(effort)로 조절함`);
      if (req.effort !== undefined) {
        // 단계 목록을 모르면 낮추지 않고 보낸 그대로 (막는 것보다 제공사 오류를 보는 편이 낫다)
        const level = r.values ? lowerEffort(req.effort, r.values.filter((v) => v !== 'none')) : req.effort;
        const fm = level ? admit(ctx, 'effort') : undefined;
        if (!level) drop(ctx, 'effort', `${card.id} 가 받는 단계가 없음`);
        else if (fm) {
          if (level !== req.effort)
            warn(ctx, { code: 'lowered', param: 'effort', message: req.effort === 'none' ? `${card.id} 는 추론을 끌 수 없어 가장 낮은 ${level} 로 보냄` : `${card.id} 는 ${req.effort} 를 받지 않아 ${level} 로 보냄`, from: req.effort, to: level });
          if (r.on_body) ctx.body = deepMerge(ctx.body, r.on_body);
          setPath(ctx.body, fm.path, wireValue(fm, level));
          on = true;
        }
      }
    } else if (r.control === 'budget' && r.budget) {
      const keys = Object.keys(r.budget.map) as Effort[];
      let n = req.reasoning_budget;
      if (n === undefined && req.effort !== undefined) {
        const level = lowerEffort(req.effort, keys);
        if (level && level !== req.effort) warn(ctx, { code: 'lowered', param: 'effort', message: `예산표에 ${req.effort} 가 없어 ${level} 로 계산`, from: req.effort, to: level });
        n = level ? r.budget.map[level] : undefined;
      }
      const fm = spec.map.reasoning_budget;
      if (n === undefined) drop(ctx, 'effort', `${card.id} 예산표로 바꿀 수 없음`);
      else if (!fm) drop(ctx, 'reasoning_budget', `${spec.id} 에 예산 필드가 없음`);
      else {
        const to = Math.min(Math.max(n, r.budget.min), r.budget.max);
        if (to !== n) warn(ctx, { code: 'clamped', param: 'reasoning_budget', message: `범위 ${r.budget.min}~${r.budget.max} 로 자름`, from: n, to });
        if (r.on_body) ctx.body = deepMerge(ctx.body, r.on_body);
        setPath(ctx.body, fm.path, to);
        on = true;
      }
    }
  }

  if (req.reasoning_summary !== undefined) {
    if (req.effort === 'none' && !on) drop(ctx, 'reasoning_summary', '추론을 끈 요청');
    else {
      const fm = admit(ctx, 'reasoning_summary');
      if (fm) {
        // 요약을 달라는 것은 추론을 켜라는 뜻이기도 하다
        if (!on && r?.on_body && r.control !== 'always') ctx.body = deepMerge(ctx.body, r.on_body);
        const wire = wireValue(fm, req.reasoning_summary);
        if (wire !== undefined) setPath(ctx.body, fm.path, wire);
      }
    }
  }
}

// ───────────────────────── 만들기·보내기

export interface Built {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: Json;
  /** prepared.warnings 와 같은 배열 */
  warnings: Warning[];
  prepared: Prepared;
  adapter: ChatAdapter;
}

export function prepare(conn: Connection, request: ChatRequest, opts: { stream?: boolean } = {}): Built {
  const stream = !!opts.stream;
  const card = findModel(conn.provider_card?.id ?? conn.provider, request.model);
  const rt = route(conn, card);
  const req: ChatRequest = { ...request };
  const ctx: Ctx = {
    req,
    spec: rt.spec,
    card,
    api_version: rt.api_version,
    body: {},
    warnings: [],
    strict: !!req.strict,
  };
  if (!card) warn(ctx, { code: 'unknown_model', param: 'model', message: `카탈로그에 없는 모델 ${request.model}: 모델별 검사 없이 보냄` });
  applySettings(ctx);
  applyReasoning(ctx);
  if (stream && rt.spec.stream_body) ctx.body = deepMerge(ctx.body, rt.spec.stream_body);

  const prepared: Prepared = { req, provider: rt.provider, entry: rt.entry, spec: rt.spec, card, api_version: ctx.api_version, stream, body: ctx.body, warnings: ctx.warnings };
  rt.adapter.build(prepared);
  const login = getLogin(conn.login);
  if (login) {
    // 로그인 방식이 받지 않는 필드는 빼고, 늘 넣어야 하는 것(store:false 등)을 넣는다. extra_body 는 그 뒤라 앱이 직접 넣은 것은 그대로 간다
    for (const path of login.use.forbidden ?? []) {
      if (getPath(prepared.body, path) === undefined) continue;
      warn(ctx, { code: 'dropped', param: path, message: `${login.name} 로는 받지 않는 필드`, from: getPath(prepared.body, path) });
      deletePath(prepared.body, path);
    }
    prepared.body = deepMerge(prepared.body, login.use.body);
  }
  let body = deepMerge(prepared.body, req.extra_body);
  for (const path of req.drop_params ?? []) deletePath(body, path);
  prepared.body = body;

  const path = (stream && rt.spec.endpoint.stream_path) || rt.spec.endpoint.path;
  return {
    url: joinUrl(rt.base_url, path.replace('{model}', encodeURIComponent(req.model)), rt.query),
    method: 'POST',
    headers: { ...rt.headers, ...req.extra_headers },
    body,
    warnings: prepared.warnings,
    prepared,
    adapter: rt.adapter,
  };
}

export async function chat(conn: Connection, request: ChatRequest): Promise<ChatResult> {
  // 스트림만 받는 로그인 방식이면 스트림으로 받아 모은다
  if (getLogin(conn.login)?.use.body?.stream === true) {
    for await (const ev of stream(conn, request)) if (ev.type === 'done') return ev.result;
    throw new ApiError('network', '스트림이 결과 없이 끝남');
  }
  const b = prepare(conn, request);
  const res = await send(b.url, { method: 'POST', headers: b.headers, body: b.body, signal: request.signal, timeout_ms: conn.timeout_ms });
  return b.adapter.parse(await res.json(), b.prepared);
}

export async function* stream(conn: Connection, request: ChatRequest): AsyncIterable<ChatEvent> {
  const b = prepare(conn, request, { stream: true });
  const res = await send(b.url, { method: 'POST', headers: { accept: 'text/event-stream', ...b.headers }, body: b.body, signal: request.signal, timeout_ms: conn.timeout_ms });
  if (!res.body) throw new ApiError('network', '응답 본문이 없음');
  yield* b.adapter.parseStream(readSse(res.body), b.prepared);
}
