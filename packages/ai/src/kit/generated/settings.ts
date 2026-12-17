// 생성 파일 — spec/concepts.yaml 에서 scripts/generate.ts 가 만든다. 손대지 말고 원본을 고친 뒤 npm run generate.

import type { Effort } from '../core/catalog.ts';
import type { ResponseFormat, Tool, ToolChoice } from '../core/types.ts';

/** 통신 방식과 무관한 공통 설정. 넣지 않은 값은 보내지 않는다. */
export interface ChatSettings {
  /** 최대 출력 토큰 (1~) — 응답(추론 토큰 포함 여부는 방식마다 다름)의 최대 토큰 수 */
  max_output_tokens?: number;
  /** 온도 (0~2) — 높을수록 무작위. 범위는 방식·모델마다 다르고 최신 추론 모델은 대부분 거부함 */
  temperature?: number;
  /** Top P (0~1) — 누적 확률 상위 p 안에서만 고름 */
  top_p?: number;
  /** Top K (1~) — 확률 상위 k개 안에서만 고름 */
  top_k?: number;
  /** 멈춤 문자열 — 이 문자열이 나오면 생성을 멈춤 */
  stop?: string[];
  /** 시드 — 같은 값이면 비슷한 결과를 내려고 시도함(보장 아님) */
  seed?: number;
  /** 등장 페널티 (-2~2) — 이미 나온 토큰을 다시 쓰지 않게 함 */
  presence_penalty?: number;
  /** 빈도 페널티 (-2~2) — 자주 나온 토큰일수록 덜 쓰게 함 */
  frequency_penalty?: number;
  /** 추론 강도 — 추론에 쓰는 노력. none 은 끄기. 모델이 받지 않는 단계는 한 단계 아래로 낮춰 보내고 경고를 남김. 예산형 모델은 모델 카드의 표로 토큰 수로 바꿈 */
  effort?: Effort;
  /** 추론 토큰 예산 (0~) — 예산형 모델에서 추론에 쓸 토큰 수를 직접 지정. effort 보다 우선 */
  reasoning_budget?: number;
  /** 추론 요약 받기 — 응답에 추론 과정(요약)을 함께 받음 */
  reasoning_summary?: boolean;
  /** 도구 — 모델이 부를 수 있는 함수 정의 */
  tools?: Tool[];
  /** 도구 선택 — auto / none / required / 특정 도구 강제 */
  tool_choice?: ToolChoice;
  /** 도구 동시 호출 — 한 번에 여러 도구를 부를 수 있게 함 */
  parallel_tool_calls?: boolean;
  /** 출력 형식 — JSON 스키마에 맞춘 출력 */
  response_format?: ResponseFormat;
  /** 최종 사용자 식별자 — 남용 탐지용 사용자 식별자(해시 권장) */
  end_user_id?: string;
  /** 서비스 등급 — 처리 우선순위·가격 등급. 값은 제공사마다 다름 */
  service_tier?: string;
  /** 로그 확률 — 출력 토큰의 로그 확률을 함께 받음 */
  logprobs?: boolean;
}

export const CHAT_SETTINGS = ["max_output_tokens","temperature","top_p","top_k","stop","seed","presence_penalty","frequency_penalty","effort","reasoning_budget","reasoning_summary","tools","tool_choice","parallel_tool_calls","response_format","end_user_id","service_tier","logprobs"] as const;
