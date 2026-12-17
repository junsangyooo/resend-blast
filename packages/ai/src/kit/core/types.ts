// 제공사와 무관한 공통 요청·응답 모양.
// 의존: ./catalog.ts, ./merge.ts, ../generated/settings.ts

import type { Effort, ModelCard, ProtocolSpec, ProviderCard, ProviderProtocol } from './catalog.ts';
import type { Json } from './merge.ts';
import type { ChatSettings } from '../generated/settings.ts';

export type { Effort, Json };

// ───────────────────────── 연결 (누구에게, 어떤 키로)

export interface Connection {
  /** 카탈로그의 제공사 id. 사용자 지정 제공사면 provider_card 를 함께 준다 */
  provider: string;
  /** 카탈로그에 없는 제공사(사용자 지정 OpenAI 호환 등) */
  provider_card?: ProviderCard;
  /** 없으면 제공사 카드의 env 순서대로 환경변수에서 찾는다 */
  api_key?: string;
  /** 제공사 기본 주소를 바꿀 때 (프록시, 지역 엔드포인트 등) */
  base_url?: string;
  /** 통신 방식을 직접 고를 때. 없으면 제공사 카드 순서 중 이 키트에 변환기가 있는 첫 번째 */
  protocol?: string;
  api_version?: string;
  headers?: Record<string, string>;
  timeout_ms?: number;
  /**
   * 구독·계정 로그인으로 받은 토큰을 쓸 때 그 방식 id (spec/login.yaml). api_key 에 접근 토큰을 넣는다.
   * 그 방식의 주소·통신 방식·필수 본문·금지 필드가 적용된다. 보통 login.ts 의 loginConnection() 이 채운다.
   */
  login?: string;
}

// ───────────────────────── 메시지

/**
 * protocol·item: 그 방식의 응답 원본 항목. 같은 방식으로 다시 보낼 때 원본(항목 id 등)을 그대로 쓰고,
 * 다른 방식이면 무시한다. 앱이 만드는 메시지에는 넣지 않는다.
 */
export type ContentPart =
  | { type: 'text'; text: string; protocol?: string; item?: Json }
  /** url 또는 base64 data 중 하나 */
  | { type: 'image'; url?: string; data?: string; media_type?: string }
  /** assistant 가 부른 도구 */
  | { type: 'tool_call'; id: string; name: string; arguments: Json; protocol?: string; item?: Json }
  /** 도구 실행 결과. user 메시지에 넣는다 */
  | { type: 'tool_result'; tool_call_id: string; content: string; is_error?: boolean }
  /** assistant 의 추론. text 는 보여 줄 글(요약일 수 있음, 가려졌으면 빈 글). item 에 서명·암호화 추론 원본 */
  | { type: 'reasoning'; text: string; protocol?: string; item?: Json };

export interface Message {
  role: 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface Tool {
  name: string;
  description?: string;
  /** JSON Schema */
  parameters: Json;
  strict?: boolean;
}

export type ToolChoice = 'auto' | 'none' | 'required' | { name: string };

export type ResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | { type: 'json_schema'; name?: string; schema: Json; strict?: boolean };

// ───────────────────────── 요청

/**
 * 공통 설정(ChatSettings)은 모두 선택. 넣지 않은 값은 요청에 싣지 않는다(= 제공사 기본값).
 * 공통 설정으로 표현되지 않는 것은 extra_body 로 그대로 보낸다.
 */
export interface ChatRequest extends ChatSettings {
  model: string;
  system?: string;
  messages: Message[];
  /** 마지막에 본문에 깊게 병합 */
  extra_body?: Json;
  extra_headers?: Record<string, string>;
  /** 본문에서 지울 점 경로 */
  drop_params?: string[];
  /** true 면 낮추기·빼기 대신 오류를 던진다 */
  strict?: boolean;
  signal?: AbortSignal;
}

// ───────────────────────── 응답

export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'refusal' | 'other';

export interface ToolCall {
  id: string;
  name: string;
  arguments: Json;
  /** JSON 으로 못 읽은 원문 */
  arguments_text?: string;
}

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
}

export interface Warning {
  /** lowered = 받는 가장 가까운 단계로 바꿈(아래 먼저), dropped = 뺌, clamped = 범위로 자름, adjusted = 다른 규칙 때문에 바꿈, unknown_model = 모델 카드 없음 */
  code: 'lowered' | 'dropped' | 'clamped' | 'unknown_model' | 'adjusted';
  param: string;
  message: string;
  from?: unknown;
  to?: unknown;
}

export interface ChatResult {
  text: string;
  reasoning?: string;
  tool_calls: ToolCall[];
  finish_reason: FinishReason;
  /** 제공사가 준 종료 이유 원문 */
  finish_reason_raw?: string;
  usage?: Usage;
  /** 대화 기록에 그대로 붙일 assistant 메시지 (추론 서명·도구 호출 포함) */
  message: Message;
  id?: string;
  model?: string;
  warnings: Warning[];
  raw: unknown;
}

export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  /** 도구 호출 하나가 다 모였을 때 */
  | { type: 'tool_call'; call: ToolCall }
  /** 마지막. 모은 결과 전체 */
  | { type: 'done'; result: ChatResult };

// ───────────────────────── 변환기 (통신 방식마다 하나)

export interface SseEvent {
  event?: string;
  data: string;
}

/** request.ts 가 설정 해석을 끝내고 변환기에 넘기는 것 */
export interface Prepared {
  req: ChatRequest;
  provider: ProviderCard;
  entry: ProviderProtocol;
  spec: ProtocolSpec;
  /** 카탈로그에 없는 모델이면 undefined */
  card?: ModelCard;
  api_version?: string;
  stream: boolean;
  /** 공통 설정과 추론 설정이 이미 들어간 본문. 변환기가 구조(메시지 등)를 채운다 */
  body: Json;
  warnings: Warning[];
}

export interface RemoteModel {
  id: string;
  name?: string;
  created?: string;
  raw: unknown;
}

export interface ChatAdapter {
  id: string;
  /** 본문에 model·messages 등 구조를 채운다 */
  build(p: Prepared): void;
  parse(json: any, p: Prepared): ChatResult;
  parseStream(events: AsyncIterable<SseEvent>, p: Prepared): AsyncIterable<ChatEvent>;
  /** 모델 목록 한 쪽을 읽는다. next 는 다음 쪽 요청에 붙일 쿼리 */
  parseModels(json: any): { models: RemoteModel[]; next?: Record<string, string> };
}
