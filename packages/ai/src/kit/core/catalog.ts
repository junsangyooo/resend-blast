// 카탈로그(사실 데이터)의 모양.
// spec/*.yaml 이 이 모양을 따르고, scripts/generate.ts 가 src/generated/catalog.ts 로 옮길 때
// `catalog: Catalog` 선언으로 타입 검사를 받는다. 다른 언어로 옮길 때는 이 파일을 스키마로 읽으면 된다.
// 의존: 없음

/** 공통 추론 강도 사다리. 'none' = 추론 끄기. 설정하지 않음(undefined)은 '보내지 않음'이다. */
export type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const EFFORTS: readonly Effort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** 받지 않는 단계면 아래로 먼저 내리고(끄기 제외), 없으면 위로. 받는 단계가 하나도 없으면 undefined */
export function lowerEffort(want: Effort, allowed: readonly Effort[]): Effort | undefined {
  if (allowed.includes(want)) return want;
  const i = EFFORTS.indexOf(want);
  for (let j = i - 1; j >= 1; j--) if (allowed.includes(EFFORTS[j]!)) return EFFORTS[j];
  for (let j = i + 1; j < EFFORTS.length; j++) if (allowed.includes(EFFORTS[j]!)) return EFFORTS[j];
  return undefined;
}

/** 기능 계열. 계열마다 통신 방식(protocol)이 따로 있다. */
export type Family = 'chat' | 'embed' | 'rerank' | 'image' | 'audio';

export type Modality = 'text' | 'image' | 'pdf' | 'audio' | 'video' | 'file';

/** 섹션 이름 → 출처. 값은 URL이거나 'models.dev' 처럼 출처 이름. */
export type Sources = Record<string, string>;

/** 인증 정보를 어디에 싣나. header 와 query 중 하나. */
export interface AuthStyle {
  header?: string;
  /** 헤더 값 앞에 붙일 말. 예: 'Bearer ' */
  prefix?: string;
  query?: string;
}

// ───────────────────────── 제공사 카드 (spec/providers/<id>.yaml)

export interface ProviderCard {
  id: string;
  name: string;
  docs: string;
  /** API 키 발급 페이지 */
  console?: string;
  /** 키를 읽을 환경변수 이름. 앞이 우선. */
  env: string[];
  /** 키 앞부분 모양. detectProvider 의 힌트일 뿐, 확정이 아니다. */
  key_prefix?: string[];
  /** 기능 계열별로 쓸 수 있는 통신 방식. 순서 = 기본 우선순위. */
  protocols: Partial<Record<Family, ProviderProtocol[]>>;
  /** 모든 요청에 붙일 고정 헤더 */
  headers?: Record<string, string>;
  sources: Sources;
  verified: string;
}

export interface ProviderProtocol {
  /** spec/protocols/<family>/<id>.yaml 의 id */
  protocol: string;
  /** 경로를 붙이기 전 주소. 예: https://api.openai.com/v1 */
  base_url: string;
  /** 통신 방식 기본 인증과 다를 때만 */
  auth?: AuthStyle;
  /** 통신 방식 기본 API 버전과 다를 때만 */
  api_version?: string;
  /** OpenAI 호환 제공사의 차이 */
  compat?: Compat;
}

/** OpenAI 호환 방식을 쓰는 제공사가 원본과 다른 점. 없으면 원본과 같다고 본다. */
export interface Compat {
  /** 최대 출력 토큰 필드 이름. 기본 max_completion_tokens */
  max_tokens_field?: 'max_tokens' | 'max_completion_tokens';
  /** 'developer' 역할을 받나. 아니면 system 으로 보낸다 */
  developer_role?: boolean;
  /** 스트리밍 끝에 사용량을 받으려면 stream_options.include_usage 가 필요한가 */
  stream_usage_option?: boolean;
  /** 응답에서 추론 텍스트가 실리는 필드 (예: reasoning_content) */
  reasoning_field?: string;
}

// ───────────────────────── 구독·계정 로그인 (spec/login.yaml)

/** 구독·계정 로그인 방식 하나. 쓸지 말지는 앱이 정한다. */
export interface LoginMethod {
  id: string;
  /** 제공사 id (카탈로그에 아직 없을 수 있다) */
  provider: string;
  name: string;
  /** oauth-browser·oauth-device: 브라우저·기기 코드 로그인 / cli: 공식 CLI 가 로그인을 들고 있음 / token: 장기 토큰 */
  kind: 'oauth-browser' | 'oauth-device' | 'cli' | 'token';
  /** 제공사가 제3자 앱의 이 방식 사용을 허용하나 */
  third_party: 'allowed' | 'prohibited' | 'unclear';
  /** 허용 조건 (예: 오픈소스·로컬 앱만) */
  conditions?: string;
  /** 키트의 코드. 'oauth' = src/login.ts, 'cli:<id>' = src/cli.ts 의 그 CLI, 'none' = 사실만 */
  code: 'oauth' | 'none' | `cli:${string}`;
  /** code 가 none 인 이유. impersonation = 다른 앱인 척해야만 동작 / not_public = 연동 방법 비공개 / planned = 아직 안 만듦 */
  no_code?: 'impersonation' | 'not_public' | 'planned';
  /** 쓸 수 있는 요금제 */
  plans?: string[];
  note: string;
  /** 정책 원문 인용 (출처는 sources) */
  quotes?: string[];
  oauth?: OAuthSpec;
  use?: LoginUse;
  sources: Sources;
  verified: string;
}

/** OAuth 로그인 사실. src/login.ts 가 이대로 움직인다 */
export interface OAuthSpec {
  /** ID 토큰 iss, 그리고 /.well-known/openid-configuration (jwks_uri, revocation_endpoint) 을 찾는 곳 */
  issuer: string;
  authorize_url: string;
  token_url: string;
  /** 요청에 쓰는 client_id. dynamic 이면 첫 등록용 값이고, 콜백이 앱 전용 client_id 를 돌려준다 */
  client_id: string;
  dynamic_client?: boolean;
  scopes: string[];
  /** 이 권한을 받아야 추론할 수 있다 */
  required_scope?: string;
  /** RFC 8707 resource. 인가·교환·갱신에 함께 보낸다 */
  resource?: string;
  /** 콜백 주소. host 는 문자 그대로 써야 한다(예: localhost 로 바꾸면 안 됨) */
  redirect: { host: string; path: string; port: number };
  /** 첫 등록 때만 보내는 앱 이름 파라미터 */
  app_name_param?: string;
  /** 기기(호스트)마다 고정값을 늘 보내는 파라미터 */
  host_id_param?: string;
  /** 다시 로그인할 때 쓰는 힌트 파라미터 */
  reauth_params?: { id_token?: string; email?: string };
  /** 접근·갱신 토큰 수명(초). 갱신 토큰이 회전형이면 rotating */
  lifetime?: { access?: number; refresh?: number; rotating?: boolean };
}

/** 로그인으로 받은 토큰을 어디에 어떻게 쓰나 */
export interface LoginUse {
  /** 카탈로그의 제공사·통신 방식 */
  provider: string;
  protocol: string;
  base_url: string;
  /** 본문에 늘 넣는 것 (예: store:false, stream:true). stream:true 면 chat() 도 스트림으로 받는다 */
  body?: Record<string, unknown>;
  /** 보내면 거절되는 본문 필드 (점 경로). 부품이 빼고 경고를 남긴다 */
  forbidden?: string[];
  /** 모델 목록: GET path → items 배열, 각 항목의 id·name 필드, filter 로 거르기 */
  models_list?: { path: string; items: string; id: string; name?: string; filter?: Record<string, string> };
}

// ───────────────────────── 공식 CLI (spec/cli/<id>.yaml)

/** 구독 로그인을 들고 있는 공식 CLI. 자식 프로세스로 띄워 쓴다(src/cli.ts). */
export interface CliSpec {
  id: string;
  name: string;
  /** 이 CLI 를 만든 제공사 id (카탈로그에 아직 없을 수 있다) */
  provider: string;
  /** 실행 파일 이름 */
  command: string;
  install: string;
  docs: string;
  /** 사실을 확인한 CLI 판 */
  checked_version: string;
  /** 구독 로그인을 쓰게 하려고 자식 프로세스에서 지우는 환경변수. 있으면 CLI 가 구독보다 먼저 쓴다 */
  strip_env: string[];
  /** 로그인 상태 확인 명령. 없으면 확인할 길이 없음 */
  status?: { args: string[]; output: 'json' | 'text' };
  /** --effort 등으로 받는 단계. null = 추론 강도를 바꿀 길 없음. 없으면(undefined) 모름 → 그대로 넘긴다 */
  effort?: Effort[] | null;
  /** 글자 단위 스트리밍을 주나 (아니면 답이 한 번에 온다) */
  text_deltas: boolean;
  /** 이어가기가 작업 폴더에 묶이나 */
  resume_per_folder?: boolean;
  /** 실제로 띄워 확인했나 (false 면 문서·소스로만 씀) */
  tested: boolean;
  sources: Sources;
  verified: string;
}

// ───────────────────────── 통신 방식 (spec/protocols/<family>/<id>.yaml)

export interface ProtocolSpec {
  id: string;
  family: Family;
  name: string;
  docs: string;
  /** 요청 주소. {model} 은 모델 ID 로 바뀐다. */
  endpoint: { method: 'POST'; path: string; stream_path?: string };
  auth: AuthStyle;
  headers?: Record<string, string>;
  api_version?: { header: string; default: string; values: string[] };
  /** 스트리밍을 켤 때 본문에 넣을 것 */
  stream_body?: Record<string, unknown>;
  /** 모델 목록 주소. query 는 늘 붙일 쿼리 (예: limit) */
  models_list?: { path: string; query?: Record<string, string> };
  /** 부품(변환기)이 요청 구조에서 직접 채우는 최상위 필드. 예: model, messages, stream */
  structural: string[];
  /** 공통 개념 → 이 방식의 필드. null = 이 방식에 없음 */
  map: Record<string, FieldMap | null>;
  /** 공식 기계 판독 스펙에서 파라미터 목록을 뽑는 방법 (scripts/params.ts) */
  params_source?: ParamsSource;
  sources: Sources;
  verified: string;
}

export interface FieldMap {
  /** 점으로 이은 본문 경로. 예: output_config.effort */
  path: string;
  /** 이 API 버전에서만 받는다 */
  versions?: string[];
  /** 공통값 → 보낼 값. 예: effort high → HIGH, reasoning_summary true → auto. null 이면 안 보냄 */
  value_map?: Record<string, unknown>;
  /** 사람이 읽을 메모 (방식이 다른 점 등) */
  note?: string;
}

export interface ParamsSource {
  kind: 'openapi';
  /** 내려받을 주소 */
  url: string;
  /** gzip 이면 true */
  gzip?: boolean;
  /** 요청 본문 스키마 이름 (components.schemas.<name>) */
  schema: string;
  /** 변경 추적용 저장소 (owner/repo) 와 파일 경로 */
  repo?: string;
  file?: string;
}

// ───────────────────────── 공통 개념 (spec/concepts.yaml)

export interface Concept {
  id: string;
  family: Family;
  type: 'integer' | 'number' | 'string' | 'boolean' | 'enum' | 'string[]' | 'object';
  values?: string[];
  min?: number;
  max?: number;
  /** same = 이름만 다름, similar = 목적은 같고 방식이 다름 */
  kind: 'same' | 'similar';
  label: { ko: string; en: string };
  description: { ko: string; en: string };
}

// ───────────────────────── 모델 카드 (spec/models/<provider>/<id>.yaml, _family/<name>.yaml)

export interface ModelCard {
  id: string;
  provider: string;
  name: string;
  aliases?: string[];
  status: 'active' | 'preview' | 'deprecated' | 'retired';
  /** 서비스 종료 예정일 (YYYY-MM-DD) */
  retires_at?: string;
  /** 이 모델을 부를 수 있는 통신 방식을 줄일 때만. 없으면 제공사 카드의 방식 전부 */
  protocols?: string[];
  limits: { context?: number; output?: number };
  modalities: { input: Modality[]; output: Modality[] };
  /** 없으면 추론 설정이 없는 모델 */
  reasoning?: ReasoningSpec;
  /** 공통 개념별 지원 여부·범위. 적지 않은 개념은 통신 방식에 있으면 지원한다고 본다 */
  params?: Record<string, ParamRule>;
  /** 기능 지원 여부. 적지 않으면 모름 */
  features?: Partial<Record<Feature, boolean>>;
  /** USD / 100만 토큰 */
  pricing?: { input?: number; output?: number; cache_read?: number; cache_write?: number };
  /** 사람이 읽을 메모 (제한 공개, 문서끼리 어긋남 등) */
  note?: string;
  sources: Sources;
  verified: string;
}

export type Feature =
  | 'tools'
  /** tool_choice 로 특정 도구·아무 도구 강제 */
  | 'tool_choice_forced'
  | 'parallel_tool_calls'
  | 'structured_output'
  /** 마지막 assistant 메시지로 답 앞부분 미리 채우기 */
  | 'prefill'
  | 'streaming';

export interface ReasoningSpec {
  /**
   * effort = 단계로 조절, budget = 토큰 예산으로 조절,
   * toggle = 켜기/끄기만, always = 항상 켜져 있고 조절 못 함
   */
  control: 'effort' | 'budget' | 'toggle' | 'always';
  /** 받는 단계. 'none' 이 있으면 끌 수 있다. control=budget 이면 budget.map 의 키와 같다 */
  values?: Effort[];
  /** 아무것도 보내지 않았을 때 제공사가 쓰는 단계 */
  default?: Effort;
  /** control=budget 일 때 예산 범위와 단계별 토큰 수 */
  budget?: { min: number; max: number; map: Partial<Record<Effort, number>> };
  /** 추론을 켤 때 함께 보낼 본문 (예: {thinking: {type: adaptive}}) */
  on_body?: Record<string, unknown>;
  /** effort='none' 일 때 보낼 본문 (예: {thinking: {type: disabled}}). 없으면 단계 필드에 'none' 을 그대로 보낸다 */
  off_body?: Record<string, unknown>;
  /** 조건부 동작 등 메모 */
  note?: string;
}

export interface ParamRule {
  supported: boolean;
  /** 이 통신 방식에서만 지원할 때 */
  protocols?: string[];
  /**
   * 추론 단계가 이것일 때만 받는다. effort 를 안 보내면 모델 기본 단계로 판단하고, 기본 단계를 모르면 막지 않는다.
   * protocols 가 있으면 그 방식에서만 이 조건을 건다.
   */
  when?: { effort: Effort[]; protocols?: string[] };
  min?: number;
  max?: number;
  default?: number | string | boolean;
  values?: string[];
  note?: string;
}

// ───────────────────────── 전체

export interface Catalog {
  providers: Record<string, ProviderCard>;
  protocols: Record<string, ProtocolSpec>;
  concepts: Record<string, Concept>;
  /** 키: '<provider>/<model id>' */
  models: Record<string, ModelCard>;
  cli: Record<string, CliSpec>;
  login: Record<string, LoginMethod>;
}
