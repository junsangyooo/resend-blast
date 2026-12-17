// Local development only: push sample mail into `wrangler dev` through its email simulation endpoint.
// All names and domains are fictional (reserved example domains, RFC 2606).
const BASE = process.env.WORKER_URL ?? 'http://localhost:8787';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const enc = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const auth = (ok) =>
  ok
    ? 'mx.cloudflare.net; dkim=pass header.d=sender; spf=pass smtp.mailfrom=sender; dmarc=pass header.from=sender'
    : 'mx.cloudflare.net; dkim=none; spf=fail smtp.mailfrom=verify.example; dmarc=fail header.from=verify.example';

function mail({ fromName, from, to, subject, body, id, inReplyTo, pdf, html, ok = true, date }) {
  const boundary = 'eb-boundary-1';
  const head = [
    `From: ${fromName ? `${enc(fromName)} <${from}>` : from}`,
    `To: ${to}`,
    `Subject: ${enc(subject)}`,
    `Message-ID: <${id}>`,
    ...(inReplyTo ? [`In-Reply-To: <${inReplyTo}>`, `References: <${inReplyTo}>`] : []),
    `Date: ${date ?? new Date().toUTCString()}`,
    `Authentication-Results: ${auth(ok)}`,
    'MIME-Version: 1.0',
  ];
  let rest;
  if (pdf) {
    rest = [
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64(body),
      `--${boundary}`,
      `Content-Type: application/pdf; name="${enc(pdf)}"`,
      `Content-Disposition: attachment; filename="${enc(pdf)}"`,
      'Content-Transfer-Encoding: base64',
      '',
      b64('%PDF-1.4\n% sample\n'.repeat(40)),
      `--${boundary}--`,
      '',
    ];
  } else if (html) {
    rest = ['Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(html), ''];
  } else {
    rest = ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(body), ''];
  }
  return { from, to, raw: [...head, ...rest].join('\r\n') };
}

const day = 86400000;
const now = Date.now();
const samples = [
  mail({ fromName: '최유나', from: 'yuna.choi@greenday.example', to: 'events@example.com', subject: 'Re: 1월 원데이 클래스 안내', body: '2명 신청합니다. 주차 가능한가요?', id: 's1@greenday.example', date: new Date(now - 3 * day).toUTCString() }),
  mail({ fromName: '한지민', from: 'jimin.han@brightlab.example', to: 'hello@example.com', subject: '협업 제안드립니다', body: '브랜드 협업 관련해 제안서를 보내 드립니다.', id: 's2@brightlab.example', pdf: '제안서.pdf', date: new Date(now - 3 * day).toUTCString() }),
  mail({ fromName: '정우진', from: 'woojin.jung@lumen-design.example', to: 'info@example.com', subject: '촬영 일정 변경 가능 여부', body: '다음 주 화요일 촬영을 목요일로 옮길 수 있을까요?', id: 's3@lumen-design.example', date: new Date(now - day).toUTCString() }),
  mail({ from: 'no-reply@verify.example', to: 'admin@example.com', subject: '계정 확인 필요', body: '24시간 안에 확인하지 않으면 계정이 정지됩니다.', id: 's4@verify.example', ok: false, html: '<p>24시간 안에 확인하지 않으면 계정이 정지됩니다.</p><p><img src="https://verify.example/track.png" width="1" height="1"><a href="https://verify.example/login">지금 확인</a></p>', date: new Date(now - day).toUTCString() }),
  mail({ fromName: '김도윤', from: 'doyun.kim@orbit-studio.example', to: 'info@example.com', subject: '세금계산서 발행 요청', body: '11월 결제분 세금계산서 발행 부탁드립니다.', id: 's5@orbit-studio.example', date: new Date(now - day).toUTCString() }),
  mail({ fromName: '이지우', from: 'jiwoo.lee@example.org', to: 'hello@example.net', subject: '두 번째 도메인으로 온 문의', body: '이 주소로도 문의드려요.', id: 's6@example.org', date: new Date(now - 2 * 3600000).toUTCString() }),
  mail({ fromName: '박서연', from: 'seoyeon.park@mintcraft.example', to: 'events@example.com', subject: 'Re: 1월 원데이 클래스 안내', body: '신청했는데 준비물이 따로 있을까요?', id: 's7@mintcraft.example', date: new Date(now - 90 * 60000).toUTCString() }),
  mail({ fromName: '이하린', from: 'harin.lee@brightlab.example', to: 'help@example.com', subject: '12월 워크숍 단체 수강 문의', id: 's8@brightlab.example', pdf: '견적 요청서.pdf', body: '안녕하세요, 스튜디오 하나 담당자님.\n\n브라이트랩 총무팀 이하린입니다.\n회사 송년 행사로 12월 20일 전후 8명 정도가 함께 들을 수 있는 워크숍을 찾고 있습니다.\n\n· 인원: 8명 내외\n· 희망 날짜: 12월 19일~21일 중 하루\n· 문의: 1인 비용, 단체 할인 여부, 준비물\n\n견적 요청서를 첨부합니다. 가능 여부와 비용을 알려 주시면 내부 검토 후 회신드리겠습니다.\n\n감사합니다.\n이하린 드림', date: new Date(now - 30 * 60000).toUTCString() }),
];

for (const s of samples) {
  const res = await fetch(`${BASE}/cdn-cgi/handler/email?from=${encodeURIComponent(s.from)}&to=${encodeURIComponent(s.to)}`, {
    method: 'POST',
    body: s.raw,
  });
  console.log(res.status, s.to, (await res.text()).slice(0, 60));
}
