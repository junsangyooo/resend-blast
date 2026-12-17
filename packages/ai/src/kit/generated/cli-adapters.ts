// 생성 파일 — spec/cli/ 와 src/cli/ 의 파일 목록 에서 scripts/generate.ts 가 만든다. 손대지 말고 원본을 고친 뒤 npm run generate.

import type { CliAdapter } from '../cli/run.ts';
import { adapter as claude_code } from '../cli/claude-code.ts';
import { adapter as codex } from '../cli/codex.ts';

export const cliAdapters: Record<string, CliAdapter> = {
  'claude-code': claude_code,
  'codex': codex,
};
