// 제공사 요약, 모델 목록. 화면 흐름은 앱이 정하고, 여기는 그때 부를 함수만 둔다.
// 의존: ./request.ts, ./core/*, ./generated/catalog.ts

import type { LoginMethod, ModelCard } from './core/catalog.ts';
import { ApiError } from './core/errors.ts';
import { joinUrl, send } from './core/http.ts';
import type { Connection } from './core/types.ts';
import { catalog } from './generated/catalog.ts';
import { getPath } from './core/merge.ts';
import { findModel, getLogin, route } from './request.ts';

export interface ProviderSummary {
  id: string;
  name: string;
  /** 키 발급 페이지 */
  console?: string;
  env: string[];
  key_prefix?: string[];
  /** 이 키트에서 대화에 쓸 수 있는 통신 방식 */
  chat_protocols: string[];
  /** 키 대신 쓸 수 있는 구독·계정 로그인 (docs/login.md). 쓸지 말지는 앱이 정한다 */
  login: LoginMethod[];
}

export function providers(): ProviderSummary[] {
  return Object.values(catalog.providers).map((p) => ({
    id: p.id,
    name: p.name,
    console: p.console,
    env: p.env,
    key_prefix: p.key_prefix,
    chat_protocols: (p.protocols.chat ?? []).map((e) => e.protocol),
    login: Object.values(catalog.login).filter((l) => l.provider === p.id),
  }));
}

export interface ListedModel {
  id: string;
  name?: string;
  created?: string;
  /** 카탈로그에 모델 카드가 있나 */
  known: boolean;
  card?: ModelCard;
  raw: unknown;
}

/** 제공사가 준 모델 한 줄에 카탈로그 카드를 붙인다 */
function listed(provider: string, m: { id: string; name?: string; created?: string; raw: unknown }): ListedModel {
  const card = findModel(provider, m.id);
  return { id: m.id, name: m.name ?? card?.name, created: m.created, known: !!card, ...(card ? { card } : {}), raw: m.raw };
}

/** 그 키로 실제 쓸 수 있는 모델 목록에 카탈로그 정보를 붙인다. 토큰을 쓰지 않는다. */
export async function listModels(conn: Connection): Promise<ListedModel[]> {
  const rt = route(conn);
  // 로그인 토큰이면 그 방식의 모델 목록 (모양이 API 키 목록과 다를 수 있다)
  const ml = getLogin(conn.login)?.use.models_list;
  if (ml) {
    const res = await send(joinUrl(rt.base_url, ml.path), { method: 'GET', headers: rt.headers, timeout_ms: conn.timeout_ms ?? 30_000 });
    const items = (getPath((await res.json()) as Record<string, unknown>, ml.items) ?? []) as Record<string, unknown>[];
    return items
      .filter((it) => Object.entries(ml.filter ?? {}).every(([k, v]) => it[k] === v))
      .map((it) => listed(rt.provider.id, { id: String(it[ml.id]), name: ml.name && typeof it[ml.name] === 'string' ? (it[ml.name] as string) : undefined, raw: it }));
  }
  if (!rt.spec.models_list) throw new ApiError('unsupported', `${rt.spec.id} 는 모델 목록 주소가 없음`);
  const out: ListedModel[] = [];
  let next: Record<string, string> | undefined = {};
  for (let page = 0; next && page < 50; page++) {
    const url = joinUrl(rt.base_url, rt.spec.models_list.path, { ...rt.spec.models_list.query, ...rt.query, ...next });
    const res = await send(url, { method: 'GET', headers: rt.headers, timeout_ms: conn.timeout_ms ?? 30_000 });
    const parsed = rt.adapter.parseModels(await res.json());
    for (const m of parsed.models) out.push(listed(rt.provider.id, m));
    next = parsed.next;
  }
  return out;
}
