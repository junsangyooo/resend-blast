// 생성 파일 — spec/protocols/ 와 src/protocols/ 의 파일 목록 에서 scripts/generate.ts 가 만든다. 손대지 말고 원본을 고친 뒤 npm run generate.

import type { ChatAdapter } from '../core/types.ts';
import { adapter as anthropic_messages } from '../protocols/chat/anthropic-messages.ts';
import { adapter as openai_chat } from '../protocols/chat/openai-chat.ts';
import { adapter as openai_responses } from '../protocols/chat/openai-responses.ts';

export const chatAdapters: Record<string, ChatAdapter> = {
  'anthropic-messages': anthropic_messages,
  'openai-chat': openai_chat,
  'openai-responses': openai_responses,
};
