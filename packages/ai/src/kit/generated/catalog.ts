// 생성 파일 — spec/ 에서 scripts/generate.ts 가 만든다. 손대지 말고 원본을 고친 뒤 npm run generate.

import type { Catalog } from '../core/catalog.ts';

export const catalog: Catalog = {
 "providers": {
  "anthropic": {
   "id": "anthropic",
   "name": "Anthropic",
   "docs": "https://platform.claude.com/docs",
   "console": "https://platform.claude.com/settings/keys",
   "env": [
    "ANTHROPIC_API_KEY"
   ],
   "key_prefix": [
    "sk-ant-"
   ],
   "protocols": {
    "chat": [
     {
      "protocol": "anthropic-messages",
      "base_url": "https://api.anthropic.com/v1"
     }
    ]
   },
   "sources": {
    "protocols": "https://platform.claude.com/docs/en/api/overview",
    "env": "https://github.com/anthropics/anthropic-sdk-typescript"
   },
   "verified": "2026-12-11"
  },
  "openai": {
   "id": "openai",
   "name": "OpenAI",
   "docs": "https://platform.openai.com/docs",
   "console": "https://platform.openai.com/api-keys",
   "env": [
    "OPENAI_API_KEY"
   ],
   "key_prefix": [
    "sk-proj-",
    "sk-svcacct-",
    "sk-"
   ],
   "protocols": {
    "chat": [
     {
      "protocol": "openai-responses",
      "base_url": "https://api.openai.com/v1"
     },
     {
      "protocol": "openai-chat",
      "base_url": "https://api.openai.com/v1"
     }
    ]
   },
   "sources": {
    "protocols": "https://platform.openai.com/docs/api-reference",
    "env": "https://github.com/openai/openai-node"
   },
   "verified": "2026-12-11"
  }
 },
 "protocols": {
  "anthropic-messages": {
   "id": "anthropic-messages",
   "family": "chat",
   "name": "Anthropic Messages",
   "docs": "https://platform.claude.com/docs/en/api/messages",
   "endpoint": {
    "method": "POST",
    "path": "/messages"
   },
   "auth": {
    "header": "x-api-key"
   },
   "api_version": {
    "header": "anthropic-version",
    "default": "2026-10-21",
    "values": [
     "2026-10-21",
     "2023-06-01"
    ]
   },
   "stream_body": {
    "stream": true
   },
   "models_list": {
    "path": "/models",
    "query": {
     "limit": "1000"
    }
   },
   "structural": [
    "model",
    "messages",
    "system",
    "stream"
   ],
   "map": {
    "max_output_tokens": {
     "path": "max_tokens",
     "note": "필수. 안 주면 부품이 모델 최대 출력(상한 32,000)으로 채움"
    },
    "temperature": {
     "path": "temperature",
     "versions": [
      "2023-06-01"
     ],
     "note": "2026-10-21 에서 삭제"
    },
    "top_p": {
     "path": "top_p",
     "versions": [
      "2023-06-01"
     ],
     "note": "2026-10-21 에서 삭제"
    },
    "top_k": {
     "path": "top_k",
     "versions": [
      "2023-06-01"
     ],
     "note": "2026-10-21 에서 삭제"
    },
    "stop": {
     "path": "stop_sequences"
    },
    "seed": null,
    "presence_penalty": null,
    "frequency_penalty": null,
    "effort": {
     "path": "output_config.effort",
     "note": "적응형 생각(thinking.type adaptive)과 함께 씀"
    },
    "reasoning_budget": {
     "path": "thinking.budget_tokens",
     "note": "thinking.type enabled 일 때만. 1024 이상, max_tokens 미만"
    },
    "reasoning_summary": {
     "path": "thinking.display",
     "value_map": {
      "true": "summarized",
      "false": "omitted"
     },
     "note": "Claude 5 이후 기본 omitted"
    },
    "tools": {
     "path": "tools"
    },
    "tool_choice": {
     "path": "tool_choice"
    },
    "parallel_tool_calls": {
     "path": "tool_choice.disable_parallel_tool_use",
     "value_map": {
      "true": false,
      "false": true
     },
     "note": "뜻이 반대(true = 동시 호출 끔). tool_choice.type 이 없으면 auto 를 채움"
    },
    "response_format": {
     "path": "output_config.format"
    },
    "end_user_id": {
     "path": "metadata.user_id"
    },
    "service_tier": {
     "path": "service_tier"
    },
    "logprobs": null
   },
   "params_source": {
    "kind": "openapi",
    "url": "https://raw.githubusercontent.com/anthropics/anthropic-sdk-python/main/scripts/mock-spec.json.gz",
    "gzip": true,
    "schema": "CreateMessageParams",
    "repo": "anthropics/anthropic-sdk-python",
    "file": "scripts/mock-spec.json.gz"
   },
   "sources": {
    "map": "https://platform.claude.com/docs/en/api/messages",
    "api_version": "https://platform.claude.com/docs/en/api/migration-2026-10-21",
    "params": "https://github.com/anthropics/anthropic-sdk-python (SDK 테스트용 스펙. 공식 배포물 아님)"
   },
   "verified": "2026-12-11"
  },
  "openai-chat": {
   "id": "openai-chat",
   "family": "chat",
   "name": "OpenAI Chat Completions",
   "docs": "https://platform.openai.com/docs/api-reference/chat",
   "endpoint": {
    "method": "POST",
    "path": "/chat/completions"
   },
   "auth": {
    "header": "Authorization",
    "prefix": "Bearer "
   },
   "stream_body": {
    "stream": true,
    "stream_options": {
     "include_usage": true
    }
   },
   "models_list": {
    "path": "/models"
   },
   "structural": [
    "model",
    "messages",
    "stream",
    "stream_options"
   ],
   "map": {
    "max_output_tokens": {
     "path": "max_completion_tokens",
     "note": "max_tokens 는 deprecated. 호환 제공사는 compat.max_tokens_field 로 바꿈"
    },
    "temperature": {
     "path": "temperature"
    },
    "top_p": {
     "path": "top_p"
    },
    "top_k": null,
    "stop": {
     "path": "stop",
     "note": "최대 4개"
    },
    "seed": {
     "path": "seed",
     "note": "스펙에서 deprecated"
    },
    "presence_penalty": {
     "path": "presence_penalty"
    },
    "frequency_penalty": {
     "path": "frequency_penalty"
    },
    "effort": {
     "path": "reasoning_effort"
    },
    "reasoning_budget": null,
    "reasoning_summary": null,
    "tools": {
     "path": "tools"
    },
    "tool_choice": {
     "path": "tool_choice"
    },
    "parallel_tool_calls": {
     "path": "parallel_tool_calls"
    },
    "response_format": {
     "path": "response_format"
    },
    "end_user_id": {
     "path": "safety_identifier",
     "note": "user 는 deprecated"
    },
    "service_tier": {
     "path": "service_tier"
    },
    "logprobs": {
     "path": "logprobs"
    }
   },
   "params_source": {
    "kind": "openapi",
    "url": "https://raw.githubusercontent.com/openai/openai-openapi/main/openapi.json",
    "schema": "CreateChatCompletionRequest",
    "repo": "openai/openai-openapi",
    "file": "openapi.json"
   },
   "sources": {
    "map": "https://platform.openai.com/docs/api-reference/chat/create",
    "params": "https://github.com/openai/openai-openapi"
   },
   "verified": "2026-12-11"
  },
  "openai-responses": {
   "id": "openai-responses",
   "family": "chat",
   "name": "OpenAI Responses",
   "docs": "https://platform.openai.com/docs/api-reference/responses",
   "endpoint": {
    "method": "POST",
    "path": "/responses"
   },
   "auth": {
    "header": "Authorization",
    "prefix": "Bearer "
   },
   "stream_body": {
    "stream": true
   },
   "models_list": {
    "path": "/models"
   },
   "structural": [
    "model",
    "input",
    "instructions",
    "stream"
   ],
   "map": {
    "max_output_tokens": {
     "path": "max_output_tokens",
     "note": "최소 16"
    },
    "temperature": {
     "path": "temperature"
    },
    "top_p": {
     "path": "top_p"
    },
    "top_k": null,
    "stop": null,
    "seed": null,
    "presence_penalty": null,
    "frequency_penalty": null,
    "effort": {
     "path": "reasoning.effort"
    },
    "reasoning_budget": null,
    "reasoning_summary": {
     "path": "reasoning.summary",
     "value_map": {
      "true": "auto",
      "false": null
     },
     "note": "auto | concise | detailed 도 extra_body 로 가능"
    },
    "tools": {
     "path": "tools"
    },
    "tool_choice": {
     "path": "tool_choice"
    },
    "parallel_tool_calls": {
     "path": "parallel_tool_calls"
    },
    "response_format": {
     "path": "text.format",
     "note": "json_schema 가 평평한 모양 {type, name, schema, strict}"
    },
    "end_user_id": {
     "path": "safety_identifier"
    },
    "service_tier": {
     "path": "service_tier"
    },
    "logprobs": null
   },
   "params_source": {
    "kind": "openapi",
    "url": "https://raw.githubusercontent.com/openai/openai-openapi/main/openapi.json",
    "schema": "CreateResponse",
    "repo": "openai/openai-openapi",
    "file": "openapi.json"
   },
   "sources": {
    "map": "https://platform.openai.com/docs/api-reference/responses/create",
    "params": "https://github.com/openai/openai-openapi"
   },
   "verified": "2026-12-11"
  }
 },
 "concepts": {
  "max_output_tokens": {
   "id": "max_output_tokens",
   "family": "chat",
   "type": "integer",
   "min": 1,
   "kind": "same",
   "label": {
    "ko": "최대 출력 토큰",
    "en": "Max output tokens"
   },
   "description": {
    "ko": "응답(추론 토큰 포함 여부는 방식마다 다름)의 최대 토큰 수",
    "en": "Upper bound on generated tokens (whether reasoning tokens count differs by protocol)"
   }
  },
  "temperature": {
   "id": "temperature",
   "family": "chat",
   "type": "number",
   "min": 0,
   "max": 2,
   "kind": "same",
   "label": {
    "ko": "온도",
    "en": "Temperature"
   },
   "description": {
    "ko": "높을수록 무작위. 범위는 방식·모델마다 다르고 최신 추론 모델은 대부분 거부함",
    "en": "Sampling randomness. Range varies; most recent reasoning models reject it"
   }
  },
  "top_p": {
   "id": "top_p",
   "family": "chat",
   "type": "number",
   "min": 0,
   "max": 1,
   "kind": "same",
   "label": {
    "ko": "Top P",
    "en": "Top P"
   },
   "description": {
    "ko": "누적 확률 상위 p 안에서만 고름",
    "en": "Nucleus sampling cutoff"
   }
  },
  "top_k": {
   "id": "top_k",
   "family": "chat",
   "type": "integer",
   "min": 1,
   "kind": "same",
   "label": {
    "ko": "Top K",
    "en": "Top K"
   },
   "description": {
    "ko": "확률 상위 k개 안에서만 고름",
    "en": "Sample only from the k most likely tokens"
   }
  },
  "stop": {
   "id": "stop",
   "family": "chat",
   "type": "string[]",
   "kind": "same",
   "label": {
    "ko": "멈춤 문자열",
    "en": "Stop sequences"
   },
   "description": {
    "ko": "이 문자열이 나오면 생성을 멈춤",
    "en": "Generation stops when any of these strings appears"
   }
  },
  "seed": {
   "id": "seed",
   "family": "chat",
   "type": "integer",
   "kind": "same",
   "label": {
    "ko": "시드",
    "en": "Seed"
   },
   "description": {
    "ko": "같은 값이면 비슷한 결과를 내려고 시도함(보장 아님)",
    "en": "Best-effort determinism"
   }
  },
  "presence_penalty": {
   "id": "presence_penalty",
   "family": "chat",
   "type": "number",
   "min": -2,
   "max": 2,
   "kind": "same",
   "label": {
    "ko": "등장 페널티",
    "en": "Presence penalty"
   },
   "description": {
    "ko": "이미 나온 토큰을 다시 쓰지 않게 함",
    "en": "Penalize tokens that already appeared"
   }
  },
  "frequency_penalty": {
   "id": "frequency_penalty",
   "family": "chat",
   "type": "number",
   "min": -2,
   "max": 2,
   "kind": "same",
   "label": {
    "ko": "빈도 페널티",
    "en": "Frequency penalty"
   },
   "description": {
    "ko": "자주 나온 토큰일수록 덜 쓰게 함",
    "en": "Penalize tokens by how often they appeared"
   }
  },
  "effort": {
   "id": "effort",
   "family": "chat",
   "type": "enum",
   "values": [
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max"
   ],
   "kind": "similar",
   "label": {
    "ko": "추론 강도",
    "en": "Reasoning effort"
   },
   "description": {
    "ko": "추론에 쓰는 노력. none 은 끄기. 모델이 받지 않는 단계는 한 단계 아래로 낮춰 보내고 경고를 남김. 예산형 모델은 모델 카드의 표로 토큰 수로 바꿈",
    "en": "Reasoning effort; none disables. Unsupported levels are lowered with a warning. Budget-based models convert via the model card table"
   }
  },
  "reasoning_budget": {
   "id": "reasoning_budget",
   "family": "chat",
   "type": "integer",
   "min": 0,
   "kind": "similar",
   "label": {
    "ko": "추론 토큰 예산",
    "en": "Reasoning budget"
   },
   "description": {
    "ko": "예산형 모델에서 추론에 쓸 토큰 수를 직접 지정. effort 보다 우선",
    "en": "Explicit reasoning token budget for budget-based models; overrides effort"
   }
  },
  "reasoning_summary": {
   "id": "reasoning_summary",
   "family": "chat",
   "type": "boolean",
   "kind": "similar",
   "label": {
    "ko": "추론 요약 받기",
    "en": "Include reasoning summary"
   },
   "description": {
    "ko": "응답에 추론 과정(요약)을 함께 받음",
    "en": "Return the reasoning (summary) alongside the answer"
   }
  },
  "tools": {
   "id": "tools",
   "family": "chat",
   "type": "object",
   "kind": "similar",
   "label": {
    "ko": "도구",
    "en": "Tools"
   },
   "description": {
    "ko": "모델이 부를 수 있는 함수 정의",
    "en": "Function definitions the model may call"
   }
  },
  "tool_choice": {
   "id": "tool_choice",
   "family": "chat",
   "type": "object",
   "kind": "similar",
   "label": {
    "ko": "도구 선택",
    "en": "Tool choice"
   },
   "description": {
    "ko": "auto / none / required / 특정 도구 강제",
    "en": "auto / none / required / a specific tool"
   }
  },
  "parallel_tool_calls": {
   "id": "parallel_tool_calls",
   "family": "chat",
   "type": "boolean",
   "kind": "similar",
   "label": {
    "ko": "도구 동시 호출",
    "en": "Parallel tool calls"
   },
   "description": {
    "ko": "한 번에 여러 도구를 부를 수 있게 함",
    "en": "Allow several tool calls in one turn"
   }
  },
  "response_format": {
   "id": "response_format",
   "family": "chat",
   "type": "object",
   "kind": "similar",
   "label": {
    "ko": "출력 형식",
    "en": "Response format"
   },
   "description": {
    "ko": "JSON 스키마에 맞춘 출력",
    "en": "JSON-schema constrained output"
   }
  },
  "end_user_id": {
   "id": "end_user_id",
   "family": "chat",
   "type": "string",
   "kind": "same",
   "label": {
    "ko": "최종 사용자 식별자",
    "en": "End-user ID"
   },
   "description": {
    "ko": "남용 탐지용 사용자 식별자(해시 권장)",
    "en": "Stable end-user identifier for abuse detection (hash it)"
   }
  },
  "service_tier": {
   "id": "service_tier",
   "family": "chat",
   "type": "string",
   "kind": "similar",
   "label": {
    "ko": "서비스 등급",
    "en": "Service tier"
   },
   "description": {
    "ko": "처리 우선순위·가격 등급. 값은 제공사마다 다름",
    "en": "Priority / price tier; values differ by provider"
   }
  },
  "logprobs": {
   "id": "logprobs",
   "family": "chat",
   "type": "boolean",
   "kind": "same",
   "label": {
    "ko": "로그 확률",
    "en": "Log probabilities"
   },
   "description": {
    "ko": "출력 토큰의 로그 확률을 함께 받음",
    "en": "Return token log probabilities"
   }
  }
 },
 "models": {
  "anthropic/claude-fable-5-1": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "note": "적응형 생각이 늘 켜져 있음. thinking.disabled 는 400"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": false,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/fable-5-1/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-fable-5-1",
   "name": "Claude Fable 5.1",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 10,
    "output": 50,
    "cache_read": 0.25,
    "cache_write": 12.5
   }
  },
  "anthropic/claude-fable-5-2": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "note": "적응형 생각이 늘 켜져 있음. thinking.disabled 는 400"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": false,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/fable-5-2/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-fable-5-2",
   "name": "Claude Fable 5.2",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 8,
    "output": 40,
    "cache_read": 0.2,
    "cache_write": 10
   }
  },
  "anthropic/claude-fable-5": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": true,
     "note": "Priority Tier 약정이 있는 조직에서만 의미 있음(약정 신규 판매 중단)",
     "values": [
      "auto",
      "standard_only"
     ],
     "default": "auto"
    },
    "effort": {
     "supported": true,
     "note": "적응형 생각이 늘 켜져 있음. thinking.disabled 는 400"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/fable-5/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-fable-5",
   "name": "Claude Fable 5",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 10,
    "output": 50,
    "cache_read": 1,
    "cache_write": 12.5
   }
  },
  "anthropic/claude-haiku-4-5-20251001": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "budget",
    "values": [
     "none",
     "minimal",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "none",
    "budget": {
     "min": 1024,
     "max": 63999,
     "map": {
      "minimal": 1024,
      "low": 2048,
      "medium": 8192,
      "high": 16384,
      "xhigh": 24576,
      "max": 32768
     }
    },
    "on_body": {
     "thinking": {
      "type": "enabled"
     }
    },
    "off_body": {
     "thinking": {
      "type": "disabled"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 단 생각(thinking)을 켜면 같이 못 씀"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 생각을 켜면 0.95~1 만"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 생각을 켜면 같이 못 씀"
    },
    "reasoning_budget": {
     "supported": true,
     "min": 1024,
     "max": 63999,
     "note": "thinking.type enabled 일 때만. max_tokens 미만. 32k 넘는 예산은 배치 처리 권장"
    },
    "reasoning_summary": {
     "supported": true,
     "default": true,
     "note": "thinking.display 기본값 summarized"
    },
    "tool_choice": {
     "supported": true,
     "note": "any·tool(강제)은 생각을 켠 상태(enabled)와 같이 못 씀"
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "standard_only"
     ],
     "default": "auto",
     "note": "Priority Tier 약정이 있는 조직에서만 의미 있음(약정 신규 판매 중단)"
    },
    "effort": {
     "supported": false,
     "note": "effort 미지원. 생각 양은 budget_tokens 로만 조절(reasoning.budget.map 으로 환산)"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": true,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/extended-thinking (예산 규칙), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "budget_map": "kit-default (공식 환산표 없음)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/haiku-4-5/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations (Active, 종료 시점 Not sooner than 2026-10-15)"
   },
   "verified": "2026-12-11",
   "id": "claude-haiku-4-5-20251001",
   "name": "Claude Haiku 4.5",
   "aliases": [
    "claude-haiku-4-5"
   ],
   "limits": {
    "context": 200000,
    "output": 64000
   },
   "pricing": {
    "input": 1,
    "output": 5,
    "cache_read": 0.1,
    "cache_write": 1.25
   }
  },
  "anthropic/claude-haiku-5-5": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "medium",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    },
    "off_body": {
     "thinking": {
      "type": "disabled"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "default": "medium",
     "note": "생각 끄기(thinking.disabled = none)는 effort high 이하에서만. xhigh·max 와 같이 보내면 400. 생각을 끈 상태에서 메시지별 effort 변경도 400"
    },
    "max_output_tokens": {
     "supported": true,
     "note": "Message Batches API 에서 output-300k-2026-03-24 베타 헤더로 300,000 까지"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/haiku-5-5/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing (100,000 토큰 이하 프롬프트 가격. 넘으면 input 0.5, output 2.5, cache_read 0.05, cache_write 0.625)",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-haiku-5-5",
   "name": "Claude Haiku 5.5",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 0.1,
    "output": 0.5,
    "cache_read": 0.01,
    "cache_write": 0.125
   }
  },
  "anthropic/claude-mythos-5-1": {
   "provider": "anthropic",
   "status": "preview",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "note": "적응형 생각이 늘 켜져 있음. thinking.disabled 는 400"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": false,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/mythos-5-1/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/pricing (limited availability: 검증 통과 조직만. 수명 주기는 Active)"
   },
   "verified": "2026-12-11",
   "id": "claude-mythos-5-1",
   "name": "Claude Mythos 5.1",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 10,
    "output": 50,
    "cache_read": 0.25,
    "cache_write": 12.5
   }
  },
  "anthropic/claude-mythos-5-2": {
   "provider": "anthropic",
   "status": "preview",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "note": "적응형 생각이 늘 켜져 있음. thinking.disabled 는 400"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": false,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/mythos-5-2/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/models/mythos-5-2/overview (Verification required: 검증 통과 조직만. 수명 주기는 Active)"
   },
   "verified": "2026-12-11",
   "id": "claude-mythos-5-2",
   "name": "Claude Mythos 5.2",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 8,
    "output": 40,
    "cache_read": 0.2,
    "cache_write": 10
   }
  },
  "anthropic/claude-mythos-5": {
   "provider": "anthropic",
   "status": "preview",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "note": "적응형 생각이 늘 켜져 있음. thinking.disabled 는 400"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/mythos-5/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/pricing (limited availability: 검증 통과 조직만. 수명 주기는 Active)"
   },
   "verified": "2026-12-11",
   "id": "claude-mythos-5",
   "name": "Claude Mythos 5",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 10,
    "output": 50,
    "cache_read": 1,
    "cache_write": 12.5
   }
  },
  "anthropic/claude-mythos-preview": {
   "provider": "anthropic",
   "status": "deprecated",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": true,
     "note": "thinking.type enabled + budget_tokens(확장 생각)도 받음. max_tokens 미만",
     "min": 1024,
     "max": 127999
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "values": [
      "low",
      "medium",
      "high",
      "max"
     ],
     "default": "high",
     "note": "xhigh 없음. 적응형 생각이 기본으로 켜져 있고 thinking.disabled 는 400"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/build-with-claude/thinking#output-limits (최대 출력 128K), https://platform.claude.com/docs/en/about-claude/pricing#long-context-pricing (1M 컨텍스트)",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations (Deprecated 2026-06-09, 종료일 To be announced), https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry (research preview, invited customers)"
   },
   "verified": "2026-12-11",
   "id": "claude-mythos-preview",
   "name": "Claude Mythos Preview",
   "limits": {
    "context": 1000000,
    "output": 128000
   }
  },
  "anthropic/claude-opus-4-5-20251101": {
   "provider": "anthropic",
   "status": "deprecated",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "budget",
    "values": [
     "none",
     "minimal",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "none",
    "budget": {
     "min": 1024,
     "max": 63999,
     "map": {
      "minimal": 1024,
      "low": 2048,
      "medium": 8192,
      "high": 16384,
      "xhigh": 24576,
      "max": 32768
     }
    },
    "on_body": {
     "thinking": {
      "type": "enabled"
     }
    },
    "off_body": {
     "thinking": {
      "type": "disabled"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 단 생각(thinking)을 켜면 같이 못 씀"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 생각을 켜면 0.95~1 만"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 생각을 켜면 같이 못 씀"
    },
    "reasoning_budget": {
     "supported": true,
     "min": 1024,
     "max": 63999,
     "note": "thinking.type enabled 일 때만. max_tokens 미만. 32k 넘는 예산은 배치 처리 권장"
    },
    "reasoning_summary": {
     "supported": true,
     "default": true,
     "note": "thinking.display 기본값 summarized"
    },
    "tool_choice": {
     "supported": true,
     "note": "any·tool(강제)은 생각을 켠 상태(enabled)와 같이 못 씀"
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "standard_only"
     ],
     "default": "auto",
     "note": "Priority Tier 약정이 있는 조직에서만 의미 있음(약정 신규 판매 중단)"
    },
    "effort": {
     "supported": true,
     "values": [
      "low",
      "medium",
      "high"
     ],
     "default": "high",
     "note": "budget_tokens 와 따로 보냄(effort = 응답 전체, budget_tokens = 생각 깊이). 생각을 꺼도 effort 는 적용"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": true,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/extended-thinking (예산 규칙), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "budget_map": "kit-default (공식 환산표 없음)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/opus-4-5/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations (2026-11-23 deprecated, 2027-01-22 종료. 대체 claude-opus-5-5)"
   },
   "verified": "2026-12-11",
   "id": "claude-opus-4-5-20251101",
   "name": "Claude Opus 4.5",
   "aliases": [
    "claude-opus-4-5"
   ],
   "retires_at": "2027-01-22",
   "limits": {
    "context": 200000,
    "output": 64000
   },
   "pricing": {
    "input": 5,
    "output": 25,
    "cache_read": 0.5,
    "cache_write": 6.25
   }
  },
  "anthropic/claude-opus-4-6": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    },
    "off_body": {
     "thinking": {
      "type": "disabled"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 단 생각(thinking)을 켜면 같이 못 씀"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 생각을 켜면 0.95~1 만"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 생각을 켜면 같이 못 씀"
    },
    "effort": {
     "supported": true,
     "values": [
      "low",
      "medium",
      "high",
      "max"
     ],
     "default": "high",
     "note": "xhigh 없음. thinking 필드를 빼면 생각 꺼짐(effort 는 응답 전체에 그대로 적용). 생각을 켜려면 thinking.type adaptive 를 같이 보냄"
    },
    "reasoning_budget": {
     "supported": true,
     "min": 1024,
     "max": 127999,
     "note": "deprecated. thinking.type enabled + budget_tokens. max_tokens 미만. adaptive + effort 권장"
    },
    "reasoning_summary": {
     "supported": true,
     "default": true,
     "note": "thinking.display 기본값 summarized"
    },
    "tool_choice": {
     "supported": true,
     "note": "any·tool(강제)은 adaptive 와는 되고, 수동 확장 생각(enabled)과는 같이 못 씀"
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "standard_only"
     ],
     "default": "auto",
     "note": "Priority Tier 약정이 있는 조직에서만 의미 있음(약정 신규 판매 중단)"
    },
    "max_output_tokens": {
     "supported": true,
     "note": "Message Batches API 에서 output-300k-2026-03-24 베타 헤더로 300,000 까지"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·display), https://platform.claude.com/docs/en/build-with-claude/extended-thinking (budget_tokens), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/opus-4-6/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-opus-4-6",
   "name": "Claude Opus 4.6",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 5,
    "output": 25,
    "cache_read": 0.5,
    "cache_write": 6.25
   }
  },
  "anthropic/claude-opus-4-7": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    },
    "off_body": {
     "thinking": {
      "type": "disabled"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": true,
     "note": "Priority Tier 약정이 있는 조직에서만 의미 있음(약정 신규 판매 중단)",
     "values": [
      "auto",
      "standard_only"
     ],
     "default": "auto"
    },
    "effort": {
     "supported": true,
     "note": "thinking 필드를 빼면 생각 꺼짐(effort 는 응답 전체에 그대로 적용). 생각을 켜려면 thinking.type adaptive 를 같이 보냄"
    },
    "max_output_tokens": {
     "supported": true,
     "note": "Message Batches API 에서 output-300k-2026-03-24 베타 헤더로 300,000 까지"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/opus-4-7/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-opus-4-7",
   "name": "Claude Opus 4.7",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 5,
    "output": 25,
    "cache_read": 0.5,
    "cache_write": 6.25
   }
  },
  "anthropic/claude-opus-4-8": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    },
    "off_body": {
     "thinking": {
      "type": "disabled"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": true,
     "note": "Priority Tier 약정이 있는 조직에서만 의미 있음(약정 신규 판매 중단)",
     "values": [
      "auto",
      "standard_only"
     ],
     "default": "auto"
    },
    "effort": {
     "supported": true,
     "note": "thinking 필드를 빼면 생각 꺼짐(effort 는 응답 전체에 그대로 적용). 생각을 켜려면 thinking.type adaptive 를 같이 보냄"
    },
    "max_output_tokens": {
     "supported": true,
     "note": "Message Batches API 에서 output-300k-2026-03-24 베타 헤더로 300,000 까지"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/opus-4-8/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-opus-4-8",
   "name": "Claude Opus 4.8",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 5,
    "output": 25,
    "cache_read": 0.5,
    "cache_write": 6.25
   }
  },
  "anthropic/claude-opus-5-5": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "medium",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "default": "medium",
     "note": "적응형 생각이 늘 켜져 있음. thinking.disabled 는 모든 effort 에서 400"
    },
    "max_output_tokens": {
     "supported": true,
     "note": "Message Batches API 에서 output-300k-2026-03-24 베타 헤더로 300,000 까지"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": false,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/opus-5-5/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-opus-5-5",
   "name": "Claude Opus 5.5",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 4,
    "output": 20,
    "cache_read": 0.2,
    "cache_write": 5
   }
  },
  "anthropic/claude-opus-5": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    },
    "off_body": {
     "thinking": {
      "type": "disabled"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "note": "생각 끄기(thinking.disabled = none)는 effort high 이하에서만. xhigh·max 와 같이 보내면 400"
    },
    "max_output_tokens": {
     "supported": true,
     "note": "Message Batches API 에서 output-300k-2026-03-24 베타 헤더로 300,000 까지"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/opus-5/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-opus-5",
   "name": "Claude Opus 5",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 5,
    "output": 25,
    "cache_read": 0.5,
    "cache_write": 6.25
   }
  },
  "anthropic/claude-sonnet-4-6": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    },
    "off_body": {
     "thinking": {
      "type": "disabled"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 단 생각(thinking)을 켜면 같이 못 씀"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 생각을 켜면 0.95~1 만"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 받음. 생각을 켜면 같이 못 씀"
    },
    "effort": {
     "supported": true,
     "values": [
      "low",
      "medium",
      "high",
      "max"
     ],
     "default": "high",
     "note": "xhigh 없음. thinking 필드를 빼면 생각 꺼짐(effort 는 응답 전체에 그대로 적용). 생각을 켜려면 thinking.type adaptive 를 같이 보냄"
    },
    "reasoning_budget": {
     "supported": true,
     "min": 1024,
     "max": 127999,
     "note": "deprecated. thinking.type enabled + budget_tokens. max_tokens 미만. adaptive + effort 권장"
    },
    "reasoning_summary": {
     "supported": true,
     "default": true,
     "note": "thinking.display 기본값 summarized"
    },
    "tool_choice": {
     "supported": true,
     "note": "any·tool(강제)은 adaptive 와는 되고, 수동 확장 생각(enabled)과는 같이 못 씀"
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "standard_only"
     ],
     "default": "auto",
     "note": "Priority Tier 약정이 있는 조직에서만 의미 있음(약정 신규 판매 중단)"
    },
    "max_output_tokens": {
     "supported": true,
     "note": "Message Batches API 에서 output-300k-2026-03-24 베타 헤더로 300,000 까지"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·display), https://platform.claude.com/docs/en/build-with-claude/extended-thinking (budget_tokens), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/sonnet-4-6/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-sonnet-4-6",
   "name": "Claude Sonnet 4.6",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 3,
    "output": 15,
    "cache_read": 0.3,
    "cache_write": 3.75
   }
  },
  "anthropic/claude-sonnet-5-5": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "effort": {
     "supported": true,
     "note": "thinking.disabled 는 400. 앞단 생각만 끄는 thinking.type between_tools 는 effort high 이하에서만 받음(xhigh·max 와 같이 보내면 400)"
    },
    "max_output_tokens": {
     "supported": true,
     "note": "Message Batches API 에서 output-300k-2026-03-24 베타 헤더로 300,000 까지"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": false,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/sonnet-5-5/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-sonnet-5-5",
   "name": "Claude Sonnet 5.5",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 2,
    "output": 10,
    "cache_read": 0.1,
    "cache_write": 2.5
   }
  },
  "anthropic/claude-sonnet-5": {
   "provider": "anthropic",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "high",
    "on_body": {
     "thinking": {
      "type": "adaptive"
     }
    },
    "off_body": {
     "thinking": {
      "type": "disabled"
     }
    }
   },
   "params": {
    "temperature": {
     "supported": false,
     "note": "2026-10-21 에서 삭제(어떤 값이든 400). 2023-06-01: 기본값이 아니면 400"
    },
    "top_p": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값 0.99 가 아니면 400(1 도 400). temperature 와 같이 보내면 기본값이어도 400"
    },
    "top_k": {
     "supported": false,
     "note": "2026-10-21 에서 삭제. 2023-06-01: 기본값이 아니면 400"
    },
    "reasoning_budget": {
     "supported": false,
     "note": "thinking.type enabled + budget_tokens 는 400. effort 로 조절"
    },
    "reasoning_summary": {
     "supported": true,
     "default": false,
     "note": "thinking.display 기본값 omitted(생각 블록이 빈 채로 옴). summarized 를 보내면 요약을 받음. 생각 토큰은 어느 쪽이든 전부 과금"
    },
    "service_tier": {
     "supported": false,
     "note": "Priority Tier 지원 목록 밖. 필드를 보냈을 때 동작은 문서에 없어 빼고 보낸다"
    },
    "max_output_tokens": {
     "supported": true,
     "note": "Message Batches API 에서 output-300k-2026-03-24 베타 헤더로 300,000 까지"
    }
   },
   "features": {
    "tools": true,
    "tool_choice_forced": true,
    "parallel_tool_calls": true,
    "structured_output": true,
    "prefill": false,
    "streaming": true
   },
   "sources": {
    "reasoning": "https://platform.claude.com/docs/en/build-with-claude/effort (단계·기본값), https://platform.claude.com/docs/en/build-with-claude/thinking#configuring-thinking (켜기·끄기)",
    "params": "https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility (샘플링·예산·display), https://platform.claude.com/docs/en/api/service-tiers (service_tier)",
    "features": "https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use (prefill·강제 도구). tools·parallel·structured·streaming 은 각 기능 문서 머리말의 supportedModels",
    "modalities": "https://platform.claude.com/docs/en/models/overview (text·image), https://platform.claude.com/docs/en/build-with-claude/pdf-support (pdf)",
    "limits": "https://platform.claude.com/docs/en/models/sonnet-5/overview",
    "pricing": "https://platform.claude.com/docs/en/about-claude/pricing",
    "status": "https://platform.claude.com/docs/en/about-claude/model-deprecations"
   },
   "verified": "2026-12-11",
   "id": "claude-sonnet-5",
   "name": "Claude Sonnet 5",
   "limits": {
    "context": 1000000,
    "output": 128000
   },
   "pricing": {
    "input": 2,
    "output": 10,
    "cache_read": 0.2,
    "cache_write": 2.5
   }
  },
  "openai/chat-latest": {
   "id": "chat-latest",
   "provider": "openai",
   "name": "Chat Latest",
   "status": "active",
   "limits": {
    "context": 400000,
    "output": 128000
   },
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함)"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "pricing": {
    "input": 5,
    "output": 30,
    "cache_read": 0.5
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "limits": "https://developers.openai.com/api/docs/models/chat-latest",
    "modalities": "https://developers.openai.com/api/docs/models/chat-latest",
    "params": "service_tier: https://developers.openai.com/api/docs/pricing",
    "features": "https://developers.openai.com/api/docs/models/chat-latest",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11"
  },
  "openai/gpt-4.1-mini": {
   "provider": "openai",
   "status": "deprecated",
   "retires_at": "2027-01-14",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/deprecations",
    "params": "service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-4.1-mini",
    "limits": "https://developers.openai.com/api/docs/models/gpt-4.1-mini",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-4.1-mini",
    "features": "https://developers.openai.com/api/docs/models/gpt-4.1-mini",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-4.1-mini",
   "name": "GPT-4.1 mini",
   "aliases": [
    "gpt-4.1-mini-2025-04-14"
   ],
   "limits": {
    "context": 1047576,
    "output": 32768
   },
   "pricing": {
    "input": 0.4,
    "output": 1.6,
    "cache_read": 0.1
   }
  },
  "openai/gpt-4.1": {
   "provider": "openai",
   "status": "deprecated",
   "retires_at": "2027-01-14",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/deprecations",
    "params": "service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-4.1",
    "limits": "https://developers.openai.com/api/docs/models/gpt-4.1",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-4.1",
    "features": "https://developers.openai.com/api/docs/models/gpt-4.1",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-4.1",
   "name": "GPT-4.1",
   "aliases": [
    "gpt-4.1-2025-04-14"
   ],
   "limits": {
    "context": 1047576,
    "output": 32768
   },
   "pricing": {
    "input": 2,
    "output": 8,
    "cache_read": 0.5
   }
  },
  "openai/gpt-4o-mini": {
   "provider": "openai",
   "status": "deprecated",
   "retires_at": "2027-01-14",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/deprecations",
    "params": "service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-4o-mini",
    "limits": "https://developers.openai.com/api/docs/models/gpt-4o-mini",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-4o-mini",
    "features": "https://developers.openai.com/api/docs/models/gpt-4o-mini",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-4o-mini",
   "name": "GPT-4o mini",
   "aliases": [
    "gpt-4o-mini-2024-07-18"
   ],
   "limits": {
    "context": 128000,
    "output": 16384
   },
   "pricing": {
    "input": 0.15,
    "output": 0.6,
    "cache_read": 0.075
   }
  },
  "openai/gpt-4o": {
   "provider": "openai",
   "status": "deprecated",
   "retires_at": "2027-01-14",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/deprecations",
    "params": "service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-4o",
    "limits": "https://developers.openai.com/api/docs/models/gpt-4o",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-4o",
    "features": "https://developers.openai.com/api/docs/models/gpt-4o",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-4o",
   "name": "GPT-4o",
   "aliases": [
    "gpt-4o-2024-08-06",
    "gpt-4o-2024-11-20"
   ],
   "limits": {
    "context": 128000,
    "output": 16384
   },
   "pricing": {
    "input": 2.5,
    "output": 10,
    "cache_read": 1.25
   }
  },
  "openai/gpt-5.1": {
   "provider": "openai",
   "status": "deprecated",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high"
    ],
    "default": "none"
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 오류)"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/deprecations",
    "params": "temperature·top_p·logprobs: https://developers.openai.com/api/docs/guides/latest-model/gpt-5.2; service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.1",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.1",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.1",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.1",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.1",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.1",
   "name": "GPT-5.1",
   "aliases": [
    "gpt-5.1-2025-11-13"
   ],
   "retires_at": "2027-04-01",
   "limits": {
    "context": 400000,
    "output": 128000
   },
   "pricing": {
    "input": 1.25,
    "output": 10,
    "cache_read": 0.125
   }
  },
  "openai/gpt-5.2-pro": {
   "provider": "openai",
   "status": "active",
   "protocols": [
    "openai-responses"
   ],
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "medium",
     "high",
     "xhigh"
    ]
   },
   "params": {
    "temperature": {
     "supported": false
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함)"
    }
   },
   "features": {
    "tools": true,
    "streaming": true,
    "structured_output": false
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "protocols": "https://developers.openai.com/api/docs/models/gpt-5.2-pro",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.2-pro",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.2-pro",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.2-pro",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.2-pro",
    "features": "tools·streaming: https://developers.openai.com/api/docs/models/gpt-5.2-pro; structured_output: models.dev",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.2-pro",
   "name": "GPT-5.2 Pro",
   "aliases": [
    "gpt-5.2-pro-2025-12-11"
   ],
   "limits": {
    "context": 400000,
    "output": 128000
   },
   "pricing": {
    "input": 21,
    "output": 168
   }
  },
  "openai/gpt-5.2": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh"
    ],
    "default": "none"
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 오류)"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "params": "temperature·top_p·logprobs: https://developers.openai.com/api/docs/guides/latest-model/gpt-5.2; service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.2",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.2",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.2",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.2",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.2",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.2",
   "name": "GPT-5.2",
   "aliases": [
    "gpt-5.2-2025-12-11"
   ],
   "limits": {
    "context": 400000,
    "output": 128000
   },
   "pricing": {
    "input": 1.75,
    "output": 14,
    "cache_read": 0.175
   }
  },
  "openai/gpt-5.3-codex": {
   "provider": "openai",
   "status": "deprecated",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh"
    ]
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    },
    "temperature": {
     "supported": true
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/deprecations",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "protocols": "https://developers.openai.com/api/docs/models/gpt-5.3-codex",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.3-codex",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.3-codex",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.3-codex",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.3-codex",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.3-codex",
   "name": "GPT-5.3-Codex",
   "retires_at": "2027-04-01",
   "protocols": [
    "openai-responses"
   ],
   "limits": {
    "context": 400000,
    "output": 128000
   },
   "pricing": {
    "input": 1.75,
    "output": 14,
    "cache_read": 0.175
   }
  },
  "openai/gpt-5.4-mini": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh"
    ],
    "default": "none"
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    },
    "temperature": {
     "supported": true
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.4-mini",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.4-mini",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.4-mini",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.4-mini",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.4-mini",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.4-mini",
   "name": "GPT-5.4 mini",
   "aliases": [
    "gpt-5.4-mini-2026-03-17"
   ],
   "limits": {
    "context": 400000,
    "output": 128000
   },
   "pricing": {
    "input": 0.75,
    "output": 4.5,
    "cache_read": 0.075
   }
  },
  "openai/gpt-5.4-nano": {
   "provider": "openai",
   "status": "deprecated",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh"
    ],
    "default": "none"
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    },
    "temperature": {
     "supported": true
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/deprecations",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.4-nano",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.4-nano",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.4-nano",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.4-nano",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.4-nano",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.4-nano",
   "name": "GPT-5.4 nano",
   "aliases": [
    "gpt-5.4-nano-2026-03-17"
   ],
   "retires_at": "2027-04-01",
   "limits": {
    "context": 400000,
    "output": 128000
   },
   "pricing": {
    "input": 0.2,
    "output": 1.25,
    "cache_read": 0.02
   }
  },
  "openai/gpt-5.4-pro": {
   "provider": "openai",
   "status": "active",
   "protocols": [
    "openai-responses"
   ],
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "medium",
     "high",
     "xhigh"
    ],
    "default": "medium"
   },
   "params": {
    "temperature": {
     "supported": false
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함)"
    }
   },
   "features": {
    "tools": true,
    "streaming": true,
    "structured_output": false
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "protocols": "https://developers.openai.com/api/docs/models/gpt-5.4-pro",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.4-pro",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.4-pro",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.4-pro",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.4-pro",
    "features": "tools·streaming: https://developers.openai.com/api/docs/models/gpt-5.4-pro; structured_output: models.dev",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.4-pro",
   "name": "GPT-5.4 Pro",
   "aliases": [
    "gpt-5.4-pro-2026-03-05"
   ],
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 30,
    "output": 180
   }
  },
  "openai/gpt-5.4": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh"
    ],
    "default": "none"
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 오류)"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "params": "temperature·top_p·logprobs: https://developers.openai.com/api/docs/guides/latest-model/gpt-5.4; service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.4",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.4",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.4",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.4",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.4",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.4",
   "name": "GPT-5.4",
   "aliases": [
    "gpt-5.4-2026-03-05"
   ],
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 2.5,
    "output": 15,
    "cache_read": 0.25
   }
  },
  "openai/gpt-5.5-pro": {
   "provider": "openai",
   "status": "active",
   "protocols": [
    "openai-responses"
   ],
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "medium",
     "high",
     "xhigh"
    ],
    "default": "high"
   },
   "params": {
    "temperature": {
     "supported": false
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함)"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "protocols": "https://developers.openai.com/api/docs/models/gpt-5.5-pro",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.5-pro",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.5-pro",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.5-pro",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.5-pro",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.5-pro",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.5-pro",
   "name": "GPT-5.5 Pro",
   "aliases": [
    "gpt-5.5-pro-2026-04-23"
   ],
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 30,
    "output": 180
   }
  },
  "openai/gpt-5.5": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh"
    ],
    "default": "medium"
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    },
    "temperature": {
     "supported": true
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.5",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.5",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.5",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.5",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.5",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.5",
   "name": "GPT-5.5",
   "aliases": [
    "gpt-5.5-2026-04-23"
   ],
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 5,
    "output": 30,
    "cache_read": 0.5
   }
  },
  "openai/gpt-5.6-cyber": {
   "id": "gpt-5.6-cyber",
   "provider": "openai",
   "name": "GPT-5.6 Cyber",
   "status": "active",
   "protocols": [
    "openai-responses"
   ],
   "limits": {
    "context": 400000,
    "output": 128000
   },
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort"
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함)"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "pricing": {
    "input": 12.5,
    "output": 75,
    "cache_read": 1.25,
    "cache_write": 15.625
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/guides/daybreak",
    "protocols": "https://developers.openai.com/api/docs/models/gpt-5.6-cyber",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.6-cyber",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-5.6-cyber",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-5.6-cyber",
    "params": "service_tier: https://developers.openai.com/api/docs/pricing",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.6-cyber",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11"
  },
  "openai/gpt-5.6-luna": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "medium"
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "values: https://developers.openai.com/api/docs/models/gpt-5.6-luna; default: https://developers.openai.com/api/docs/guides/reasoning",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.6-luna",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.6-luna",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.6-luna",
   "name": "GPT-5.6 Luna",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 0.2,
    "output": 1.2,
    "cache_read": 0.02,
    "cache_write": 0.25
   }
  },
  "openai/gpt-5.6-sol": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "medium"
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "values: https://developers.openai.com/api/docs/models/gpt-5.6-sol; default: https://developers.openai.com/api/docs/guides/reasoning",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "aliases": "https://developers.openai.com/api/docs/models/gpt-5.6-sol",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.6-sol",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.6-sol",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.6-sol",
   "name": "GPT-5.6 Sol",
   "aliases": [
    "gpt-5.6"
   ],
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 5,
    "output": 30,
    "cache_read": 0.5,
    "cache_write": 6.25
   }
  },
  "openai/gpt-5.6-terra": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "medium"
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "values: https://developers.openai.com/api/docs/models/gpt-5.6-terra; default: https://developers.openai.com/api/docs/guides/reasoning",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "limits": "https://developers.openai.com/api/docs/models/gpt-5.6-terra",
    "features": "https://developers.openai.com/api/docs/models/gpt-5.6-terra",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-5.6-terra",
   "name": "GPT-5.6 Terra",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 2,
    "output": 12,
    "cache_read": 0.2,
    "cache_write": 2.5
   }
  },
  "openai/gpt-6-astra-healthcare": {
   "provider": "openai",
   "status": "active",
   "protocols": [
    "openai-responses"
   ],
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ]
   },
   "params": {
    "temperature": {
     "supported": false
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/changelog",
    "protocols": "https://developers.openai.com/api/docs/changelog",
    "limits": "models.dev",
    "modalities": "models.dev",
    "reasoning": "models.dev",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "features": "models.dev",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6-astra-healthcare",
   "name": "GPT-6 Astra Healthcare",
   "pricing": {
    "input": 10,
    "output": 50,
    "cache_read": 1
   }
  },
  "openai/gpt-6-astra": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ]
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 거부). none 을 못 받는 모델은 항상 거부"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건. Responses 에서는 top_logprobs 와 include 의 message.output_text.logprobs 도 빼야 함"
    },
    "tools": {
     "supported": true,
     "protocols": [
      "openai-responses"
     ],
     "note": "Chat Completions 로도 부를 수 있지만 도구 호출은 Responses 만"
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast",
      "ultrafast"
     ],
     "note": "가격표·가이드에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리. ultrafast 는 Responses 만"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-6-astra",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature·top_p·logprobs·tools: https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra; service_tier: https://developers.openai.com/api/docs/pricing",
    "limits": "https://developers.openai.com/api/docs/models/gpt-6-astra",
    "features": "https://developers.openai.com/api/docs/models/gpt-6-astra",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6-astra",
   "name": "GPT-6 Astra",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 10,
    "output": 50,
    "cache_read": 1,
    "cache_write": 12.5
   }
  },
  "openai/gpt-6-cyber": {
   "id": "gpt-6-cyber",
   "provider": "openai",
   "name": "GPT-6 Cyber",
   "status": "active",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort"
   },
   "params": {
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함)"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "pricing": {
    "input": 20,
    "output": 100,
    "cache_read": 2,
    "cache_write": 25
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/guides/daybreak",
    "limits": "https://developers.openai.com/api/docs/models/gpt-6-cyber",
    "modalities": "https://developers.openai.com/api/docs/models/gpt-6-cyber",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-6-cyber",
    "params": "service_tier: https://developers.openai.com/api/docs/pricing",
    "features": "https://developers.openai.com/api/docs/models/gpt-6-cyber",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11"
  },
  "openai/gpt-6-luna": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "medium"
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 거부). none 을 못 받는 모델은 항상 거부"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건. Responses 에서는 top_logprobs 와 include 의 message.output_text.logprobs 도 빼야 함"
    },
    "tools": {
     "supported": true,
     "protocols": [
      "openai-chat",
      "openai-responses"
     ],
     "note": "Chat Completions 는 reasoning_effort=none 일 때만 함수 호출. 내장 도구는 Responses 만",
     "when": {
      "effort": [
       "none"
      ],
      "protocols": [
       "openai-chat"
      ]
     }
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표·가이드에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리. ultrafast 는 Responses 만"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-6-luna",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature·top_p·logprobs: https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra; tools: https://developers.openai.com/api/docs/models/gpt-6-luna; service_tier: https://developers.openai.com/api/docs/pricing",
    "limits": "https://developers.openai.com/api/docs/models/gpt-6-luna",
    "features": "https://developers.openai.com/api/docs/models/gpt-6-luna",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6-luna",
   "name": "GPT-6 Luna",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 0.1,
    "output": 0.5,
    "cache_read": 0.01,
    "cache_write": 0.125
   }
  },
  "openai/gpt-6-sol": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "medium"
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 거부). none 을 못 받는 모델은 항상 거부"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건. Responses 에서는 top_logprobs 와 include 의 message.output_text.logprobs 도 빼야 함"
    },
    "tools": {
     "supported": true,
     "protocols": [
      "openai-chat",
      "openai-responses"
     ],
     "note": "Chat Completions 는 reasoning_effort=none 일 때만 함수 호출. 내장 도구는 Responses 만",
     "when": {
      "effort": [
       "none"
      ],
      "protocols": [
       "openai-chat"
      ]
     }
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표·가이드에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리. ultrafast 는 Responses 만"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-6-sol",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature·top_p·logprobs: https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra; tools: https://developers.openai.com/api/docs/models/gpt-6-sol; service_tier: https://developers.openai.com/api/docs/pricing",
    "limits": "https://developers.openai.com/api/docs/models/gpt-6-sol",
    "features": "https://developers.openai.com/api/docs/models/gpt-6-sol",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6-sol",
   "name": "GPT-6 Sol",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 2,
    "output": 10,
    "cache_read": 0.2,
    "cache_write": 2.5
   }
  },
  "openai/gpt-6.1-sol-healthcare": {
   "provider": "openai",
   "status": "active",
   "protocols": [
    "openai-responses"
   ],
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ]
   },
   "params": {
    "temperature": {
     "supported": false
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/changelog",
    "protocols": "https://developers.openai.com/api/docs/changelog",
    "limits": "models.dev",
    "modalities": "models.dev",
    "reasoning": "models.dev",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "features": "models.dev",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6.1-sol-healthcare",
   "name": "GPT-6.1 Sol Healthcare",
   "pricing": {
    "input": 2,
    "output": 10,
    "cache_read": 0.1
   }
  },
  "openai/gpt-6.1-sol": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "medium"
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 거부). none 을 못 받는 모델은 항상 거부"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건. Responses 에서는 top_logprobs 와 include 의 message.output_text.logprobs 도 빼야 함"
    },
    "tools": {
     "supported": true,
     "protocols": [
      "openai-responses"
     ],
     "note": "Chat Completions 로도 부를 수 있지만 도구 호출은 Responses 만"
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast",
      "ultrafast"
     ],
     "note": "가격표·가이드에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리. ultrafast 는 Responses 만"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-6.1-sol",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature·top_p·logprobs·tools: https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra; service_tier: https://developers.openai.com/api/docs/pricing",
    "limits": "https://developers.openai.com/api/docs/models/gpt-6.1-sol",
    "features": "https://developers.openai.com/api/docs/models/gpt-6.1-sol",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6.1-sol",
   "name": "GPT-6.1 Sol",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 2,
    "output": 10,
    "cache_read": 0.1,
    "cache_write": 2.5
   }
  },
  "openai/gpt-6.1-terra": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "none",
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ],
    "default": "medium"
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 거부). none 을 못 받는 모델은 항상 거부"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건. Responses 에서는 top_logprobs 와 include 의 message.output_text.logprobs 도 빼야 함"
    },
    "tools": {
     "supported": true,
     "protocols": [
      "openai-responses"
     ],
     "note": "Chat Completions 로도 부를 수 있지만 도구 호출은 Responses 만"
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "flex",
      "priority",
      "fast"
     ],
     "note": "가격표·가이드에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리. ultrafast 는 Responses 만"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "https://developers.openai.com/api/docs/models/gpt-6.1-terra",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature·top_p·logprobs·tools: https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra; service_tier: https://developers.openai.com/api/docs/pricing",
    "limits": "https://developers.openai.com/api/docs/models/gpt-6.1-terra",
    "features": "https://developers.openai.com/api/docs/models/gpt-6.1-terra",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6.1-terra",
   "name": "GPT-6.1 Terra",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 1,
    "output": 5,
    "cache_read": 0.05,
    "cache_write": 1.25
   }
  },
  "openai/gpt-6.2-astra-healthcare": {
   "provider": "openai",
   "status": "active",
   "protocols": [
    "openai-responses"
   ],
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ]
   },
   "params": {
    "temperature": {
     "supported": false
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/changelog",
    "protocols": "https://developers.openai.com/api/docs/changelog",
    "limits": "models.dev",
    "modalities": "models.dev",
    "reasoning": "models.dev",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "features": "models.dev",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6.2-astra-healthcare",
   "name": "GPT-6.2 Astra Healthcare",
   "pricing": {
    "input": 8,
    "output": 40,
    "cache_read": 0.4,
    "cache_write": 10
   }
  },
  "openai/gpt-6.2-astra": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ]
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 거부). none 을 못 받는 모델은 항상 거부"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건. Responses 에서는 top_logprobs 와 include 의 message.output_text.logprobs 도 빼야 함"
    },
    "tools": {
     "supported": true,
     "protocols": [
      "openai-responses"
     ],
     "note": "Chat Completions 로도 부를 수 있지만 도구 호출은 Responses 만"
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast",
      "ultrafast"
     ],
     "note": "가격표·가이드에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리. ultrafast 는 Responses 만"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "none 거부: https://developers.openai.com/api/docs/models/gpt-6.2-astra; values: models.dev",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature·top_p·logprobs·tools: https://developers.openai.com/api/docs/guides/latest-model; service_tier: https://developers.openai.com/api/docs/guides/flex-processing, https://developers.openai.com/api/docs/guides/ultrafast-mode",
    "limits": "https://developers.openai.com/api/docs/models/gpt-6.2-astra",
    "features": "https://developers.openai.com/api/docs/models/gpt-6.2-astra",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6.2-astra",
   "name": "GPT-6.2 Astra",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 8,
    "output": 40,
    "cache_read": 0.4,
    "cache_write": 10
   }
  },
  "openai/gpt-6.2-sol-healthcare": {
   "provider": "openai",
   "status": "active",
   "protocols": [
    "openai-responses"
   ],
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "modalities": {
    "input": [
     "text",
     "image",
     "pdf"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ]
   },
   "params": {
    "temperature": {
     "supported": false
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast"
     ],
     "note": "가격표에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/changelog",
    "protocols": "https://developers.openai.com/api/docs/changelog",
    "limits": "models.dev",
    "modalities": "models.dev",
    "reasoning": "models.dev",
    "params": "temperature: models.dev; service_tier: https://developers.openai.com/api/docs/pricing",
    "features": "models.dev",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6.2-sol-healthcare",
   "name": "GPT-6.2 Sol Healthcare",
   "pricing": {
    "input": 2,
    "output": 10,
    "cache_read": 0.1,
    "cache_write": 2.5
   }
  },
  "openai/gpt-6.2-sol": {
   "provider": "openai",
   "status": "active",
   "modalities": {
    "input": [
     "text",
     "image"
    ],
    "output": [
     "text"
    ]
   },
   "reasoning": {
    "control": "effort",
    "values": [
     "low",
     "medium",
     "high",
     "xhigh",
     "max"
    ]
   },
   "params": {
    "effort": {
     "supported": true,
     "note": "Responses 는 reasoning.mode(standard | pro)도 받음. effort 와 별개"
    },
    "temperature": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "reasoning effort 가 none 일 때만 받음(그 외 거부). none 을 못 받는 모델은 항상 거부"
    },
    "top_p": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건"
    },
    "logprobs": {
     "supported": true,
     "when": {
      "effort": [
       "none"
      ]
     },
     "note": "temperature 와 같은 조건. Responses 에서는 top_logprobs 와 include 의 message.output_text.logprobs 도 빼야 함"
    },
    "tools": {
     "supported": true,
     "protocols": [
      "openai-responses"
     ],
     "note": "Chat Completions 로도 부를 수 있지만 도구 호출은 Responses 만"
    },
    "service_tier": {
     "supported": true,
     "values": [
      "auto",
      "default",
      "priority",
      "fast",
      "ultrafast"
     ],
     "note": "가격표·가이드에 나온 등급만 적음(scale 은 확인 못 함). fast 와 priority 는 같은 처리. ultrafast 는 Responses 만"
    }
   },
   "features": {
    "tools": true,
    "structured_output": true,
    "streaming": true
   },
   "sources": {
    "status": "https://developers.openai.com/api/docs/models/all",
    "modalities": "https://developers.openai.com/api/docs/models",
    "reasoning": "none 거부: https://developers.openai.com/api/docs/models/gpt-6.2-sol; values: models.dev",
    "params": "effort: https://developers.openai.com/api/docs/guides/reasoning; temperature·top_p·logprobs·tools: https://developers.openai.com/api/docs/guides/latest-model; service_tier: https://developers.openai.com/api/docs/guides/flex-processing, https://developers.openai.com/api/docs/guides/ultrafast-mode",
    "limits": "https://developers.openai.com/api/docs/models/gpt-6.2-sol",
    "features": "https://developers.openai.com/api/docs/models/gpt-6.2-sol",
    "pricing": "https://developers.openai.com/api/docs/pricing"
   },
   "verified": "2026-12-11",
   "id": "gpt-6.2-sol",
   "name": "GPT-6.2 Sol",
   "limits": {
    "context": 1050000,
    "output": 128000
   },
   "pricing": {
    "input": 2,
    "output": 10,
    "cache_read": 0.1,
    "cache_write": 2.5
   }
  }
 },
 "cli": {
  "claude-code": {
   "id": "claude-code",
   "name": "Claude Code",
   "provider": "anthropic",
   "command": "claude",
   "install": "npm install -g @anthropic-ai/claude-code",
   "docs": "https://code.claude.com/docs/en/headless",
   "checked_version": "2.1.337",
   "strip_env": [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY"
   ],
   "status": {
    "args": [
     "auth",
     "status"
    ],
    "output": "json"
   },
   "effort": [
    "low",
    "medium",
    "high",
    "xhigh",
    "max"
   ],
   "text_deltas": true,
   "resume_per_folder": false,
   "tested": true,
   "sources": {
    "headless": "https://code.claude.com/docs/en/headless",
    "flags": "https://code.claude.com/docs/en/cli-reference",
    "auth": "https://code.claude.com/docs/en/authentication",
    "events": "https://code.claude.com/docs/en/agent-sdk/typescript"
   },
   "verified": "2026-12-13"
  },
  "codex": {
   "id": "codex",
   "name": "Codex CLI",
   "provider": "openai",
   "command": "codex",
   "install": "npm install -g @openai/codex",
   "docs": "https://learn.chatgpt.com/docs/non-interactive-mode",
   "checked_version": "0.177.3",
   "strip_env": [
    "CODEX_API_KEY",
    "CODEX_ACCESS_TOKEN"
   ],
   "status": {
    "args": [
     "login",
     "status"
    ],
    "output": "text"
   },
   "text_deltas": false,
   "resume_per_folder": false,
   "tested": true,
   "sources": {
    "exec": "https://learn.chatgpt.com/docs/non-interactive-mode",
    "auth": "https://learn.chatgpt.com/docs/auth",
    "config": "https://developers.openai.com/codex/config-reference",
    "events": "https://github.com/openai/codex/blob/main/codex-rs/exec/src/exec_events.rs"
   },
   "verified": "2026-12-13"
  }
 },
 "login": {
  "anthropic-claude-code-cli": {
   "id": "anthropic-claude-code-cli",
   "provider": "anthropic",
   "name": "Claude 구독 — Claude Code CLI 경유",
   "kind": "cli",
   "third_party": "unclear",
   "conditions": "사용자 본인이 수정하지 않은 claude 에 자기 구독으로 로그인해 쓰는 것은 허용. 제품이 \"claude.ai 로그인\"을 기능으로 내세우는 것은 사전 승인이 필요하다고 적혀 있음",
   "code": "cli:claude-code",
   "plans": [
    "Pro",
    "Max",
    "Ultra",
    "Team",
    "Enterprise"
   ],
   "note": "앱이 claude -p 를 자식 프로세스로 띄우고, claude 가 들고 있는 사용자 로그인으로 보낸다. 토큰을 앱이 만지지 않는다. 지원 문서(2026-10-30)는 claude -p 사용이 구독 한도에서 나간다고 적는다.",
   "quotes": [
    "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code",
    "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK.",
    "Claude Agent SDK, `claude -p`, and third-party app usage still draw from your subscription limits."
   ],
   "sources": {
    "legal": "https://code.claude.com/docs/en/legal-and-compliance",
    "agent_sdk": "https://code.claude.com/docs/en/agent-sdk/overview",
    "support": "https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan",
    "headless": "https://code.claude.com/docs/en/headless"
   },
   "verified": "2026-12-13"
  },
  "anthropic-setup-token": {
   "id": "anthropic-setup-token",
   "provider": "anthropic",
   "name": "Claude 구독 — 1년 토큰(claude setup-token)을 Claude Code CLI 에",
   "kind": "token",
   "third_party": "unclear",
   "conditions": "Claude Code CLI 경유와 같음",
   "code": "cli:claude-code",
   "plans": [
    "Pro",
    "Max",
    "Ultra",
    "Team",
    "Enterprise"
   ],
   "note": "사용자가 claude setup-token 으로 받은 토큰을 앱이 자식 claude 에 CLAUDE_CODE_OAUTH_TOKEN 환경변수로 넘긴다(cliChat 의 env). 권한은 user:inference 하나, 365일. 이 토큰을 API 에 직접 쓰는 것은 아래 직접 호출과 같아 막혀 있다.",
   "quotes": [
    "generate a one-year OAuth token with `claude setup-token`"
   ],
   "sources": {
    "auth": "https://code.claude.com/docs/en/authentication"
   },
   "verified": "2026-12-13"
  },
  "anthropic-oauth-direct": {
   "id": "anthropic-oauth-direct",
   "provider": "anthropic",
   "name": "Claude 구독 토큰으로 API 직접 호출",
   "kind": "oauth-browser",
   "third_party": "prohibited",
   "code": "none",
   "no_code": "impersonation",
   "note": "Claude Code 의 client_id 로 로그인해 api.anthropic.com 에 Bearer 로 보내는 길. 서버가 2026-01-09부터 Claude Code 가 아닌 요청을 막아, Claude Code 인 척(client_id, 시스템 프롬프트 첫 줄, beta 헤더)해야만 동작한다. 같은 구독은 Claude Code CLI 경유로 쓸 수 있다.",
   "quotes": [
    "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users.",
    "developers may not collect, store, or intermediate Claude.ai credentials or session tokens",
    "Yesterday we tightened our safeguards against spoofing the Claude Code harness"
   ],
   "sources": {
    "legal": "https://code.claude.com/docs/en/legal-and-compliance",
    "enforcement": "https://x.com/trq212/status/2009689809875591565"
   },
   "verified": "2026-12-13"
  },
  "openai-sign-in-with-chatgpt": {
   "id": "openai-sign-in-with-chatgpt",
   "provider": "openai",
   "name": "Sign in with ChatGPT (ChatGPT 요금제로 Responses API)",
   "kind": "oauth-browser",
   "third_party": "allowed",
   "conditions": "오픈소스·로컬에서 도는 앱은 승인 없이. 유료·원격 호스팅 앱은 관심 신청서를 내야 함",
   "code": "oauth",
   "plans": [
    "Go",
    "Plus",
    "Pro",
    "Business"
   ],
   "note": "OpenAI 가 제3자 앱용으로 연 공식 경로. 앱마다 client_id 를 동적으로 받아 흉내가 필요 없다. 공개 api.openai.com/v1/responses 를 부르되 store:false·stream:true 가 필수이고, temperature·max_output_tokens 등 받지 않는 필드는 use.forbidden 에 있다. 요금제는 도움말(2026-12-12 갱신) 기준이고, quickstart·쿡북은 Plus·Pro 만 적는다. Plus 는 5시간 한도를 모든 앱이 나눠 쓴다.",
   "quotes": [
    "Let users run AI workloads in your tools with their ChatGPT plan, without requiring them to provide an API key.",
    "If you're interested in offering it in a paid or remotely hosted app, complete the interest form",
    "do not point it at ChatGPT's backend-api endpoints"
   ],
   "oauth": {
    "issuer": "https://auth.openai.com",
    "authorize_url": "https://auth.openai.com/api/accounts/authorize",
    "token_url": "https://auth.openai.com/api/accounts/oauth/token",
    "client_id": "dynamic_agent_client",
    "dynamic_client": true,
    "scopes": [
     "openid",
     "profile",
     "email",
     "offline_access",
     "resource.invoke",
     "chatgpt.tokens.use.direct"
    ],
    "required_scope": "chatgpt.tokens.use.direct",
    "resource": "https://api.openai.com/v1",
    "redirect": {
     "host": "127.0.0.1",
     "path": "/auth/callback",
     "port": 1455
    },
    "app_name_param": "agent_name_hint",
    "host_id_param": "ext_agent_host_id",
    "reauth_params": {
     "id_token": "id_token_hint",
     "email": "login_hint"
    },
    "lifetime": {
     "access": 3600,
     "refresh": 2592000,
     "rotating": true
    }
   },
   "use": {
    "provider": "openai",
    "protocol": "openai-responses",
    "base_url": "https://api.openai.com/v1",
    "body": {
     "store": false,
     "stream": true,
     "include": [
      "reasoning.encrypted_content"
     ]
    },
    "forbidden": [
     "background",
     "conversation",
     "max_output_tokens",
     "max_tool_calls",
     "metadata",
     "moderation",
     "multi_agent",
     "prompt",
     "prompt_cache_retention",
     "safety_identifier",
     "temperature",
     "top_logprobs",
     "top_p",
     "truncation",
     "user",
     "previous_response_id",
     "service_tier"
    ],
    "models_list": {
     "path": "/models",
     "items": "models",
     "id": "slug",
     "name": "display_name",
     "filter": {
      "visibility": "list"
     }
    }
   },
   "sources": {
    "quickstart": "https://developers.openai.com/siwc/quickstart",
    "open_source": "https://developers.openai.com/siwc/token-sharing-open-source",
    "sign_in": "https://developers.openai.com/siwc/token-sharing-open-source/sign-in",
    "tokens": "https://developers.openai.com/siwc/token-sharing-open-source/token-reference",
    "sessions": "https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions",
    "inference": "https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference",
    "limits": "https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations",
    "errors": "https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery",
    "plans": "https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites"
   },
   "verified": "2026-12-13"
  },
  "openai-codex-cli": {
   "id": "openai-codex-cli",
   "provider": "openai",
   "name": "ChatGPT 요금제 — Codex CLI 경유",
   "kind": "cli",
   "third_party": "unclear",
   "conditions": "금지 문구는 없고, 자기 계정으로 codex exec 를 돌리는 공식 안내가 있음(신뢰할 수 있는 비공개 자동화용). 자동화에는 API 키를 권함",
   "code": "cli:codex",
   "note": "앱이 codex exec --json 을 자식 프로세스로 띄우고, codex 가 들고 있는 ChatGPT 로그인으로 보낸다. 답은 글자 단위가 아니라 한 번에 온다.",
   "quotes": [
    "Use API key authentication for programmatic Codex CLI workflows, such as CI/CD jobs.",
    "Use this guide only if you specifically need to run the workflow as your Codex account."
   ],
   "sources": {
    "auth": "https://learn.chatgpt.com/docs/auth",
    "ci": "https://learn.chatgpt.com/docs/auth/ci-cd-auth"
   },
   "verified": "2026-12-13"
  },
  "openai-codex-oauth-direct": {
   "id": "openai-codex-oauth-direct",
   "provider": "openai",
   "name": "Codex 로그인 토큰으로 chatgpt.com backend-api 직접 호출",
   "kind": "oauth-browser",
   "third_party": "unclear",
   "code": "none",
   "no_code": "impersonation",
   "note": "Codex 의 client_id(app_EMoamEEZ73f0CkXaXp7hrann)로 로그인해 chatgpt.com/backend-api/codex 에 보내는 길. 금지 문구도 허용 문구도 없지만 Codex 인 척(client_id, originator, Codex 지시문)해야 한다. 같은 일을 공식으로 하는 길이 Sign in with ChatGPT 다.",
   "quotes": [
    "do not point it at ChatGPT's backend-api endpoints"
   ],
   "sources": {
    "siwc": "https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference",
    "codex_source": "https://github.com/openai/codex/blob/main/codex-rs/login/src/server.rs"
   },
   "verified": "2026-12-13"
  }
 }
};
