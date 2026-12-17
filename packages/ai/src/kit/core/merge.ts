// 객체 병합과 점 경로(a.b.c) 읽기·쓰기.
// 의존: 없음

export type Json = Record<string, unknown>;

export function isPlainObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * 객체는 깊게 병합하고, 배열·스칼라는 뒤 값이 이긴다.
 * over 의 undefined 는 무시한다(= 건드리지 않음). null 은 null 로 덮어쓴다.
 * 원본은 바꾸지 않는다.
 */
export function deepMerge<T extends Json>(base: T, over: Json | undefined): T {
  if (!over) return base;
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    const cur = out[k];
    out[k] = isPlainObject(cur) && isPlainObject(v) ? deepMerge(cur, v) : v;
  }
  return out as T;
}

export function getPath(obj: Json, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** 중간 객체가 없으면 만든다. */
export function setPath(obj: Json, path: string, value: unknown): void {
  const keys = path.split('.');
  let cur: Json = obj;
  for (const key of keys.slice(0, -1)) {
    const next = cur[key];
    if (!isPlainObject(next)) cur[key] = {};
    cur = cur[key] as Json;
  }
  cur[keys[keys.length - 1]!] = value;
}

/** 지운 뒤 비게 된 중간 객체도 지운다. */
export function deletePath(obj: Json, path: string): void {
  const keys = path.split('.');
  const parents: Json[] = [];
  let cur: Json = obj;
  for (const key of keys.slice(0, -1)) {
    const next = cur[key];
    if (!isPlainObject(next)) return;
    parents.push(cur);
    cur = next;
  }
  delete cur[keys[keys.length - 1]!];
  for (let i = parents.length - 1; i >= 0; i--) {
    const key = keys[i]!;
    const child = parents[i]![key];
    if (isPlainObject(child) && Object.keys(child).length === 0) delete parents[i]![key];
    else break;
  }
}

/** 도구 인자 JSON 글자 → 객체. 깨졌으면 빈 객체와 원문 */
export function parseArgs(text: string | undefined): { arguments: Json; arguments_text?: string } {
  if (!text) return { arguments: {} };
  try {
    const v = JSON.parse(text);
    return { arguments: isPlainObject(v) ? v : { value: v } };
  } catch {
    return { arguments: {}, arguments_text: text };
  }
}
