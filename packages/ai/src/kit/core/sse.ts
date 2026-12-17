// Server-Sent Events 파서. 응답 본문 스트림 → {event, data} 묶음.
// 의존: ./types.ts (타입만)

import type { SseEvent } from './types.ts';

export async function* readSse(body: ReadableStream<Uint8Array>): AsyncIterable<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let event: string | undefined;
  let data: string[] = [];

  const flush = (): SseEvent | undefined => {
    const out = data.length ? { event, data: data.join('\n') } : undefined;
    event = undefined;
    data = [];
    return out;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.search(/\r\n|\r|\n/)) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + (buf[nl] === '\r' && buf[nl + 1] === '\n' ? 2 : 1));
        if (line === '') {
          const ev = flush();
          if (ev) yield ev;
        } else if (!line.startsWith(':')) {
          const i = line.indexOf(':');
          const field = i < 0 ? line : line.slice(0, i);
          const val = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '');
          if (field === 'event') event = val;
          else if (field === 'data') data.push(val);
        }
      }
      if (done) break;
    }
    if (buf) {
      // 마지막 줄 뒤에 빈 줄이 없는 경우
      const i = buf.indexOf(':');
      if (buf.slice(0, i) === 'data') data.push(buf.slice(i + 1).replace(/^ /, ''));
    }
    const ev = flush();
    if (ev) yield ev;
  } finally {
    reader.releaseLock();
  }
}
