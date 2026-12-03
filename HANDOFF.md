# 나중에 이어가기

새 세션은 이 문서부터 읽는다. 원본 `email-blast` 저장소는 더 이상 열 수 없으므로, 필요한 것은 전부 이 저장소에 있다.
개발 규칙·구조는 `AGENTS.md`, 확정된 동작 규칙과 화면 문구 원칙은 `docs/decisions.md`.

> 이 저장소는 **공개(public)** 다. 실제 키, 수신자 주소, 운영 데이터, 특정 회사 이름을 커밋하지 않는다.
> 그런 것은 전부 gitignore 대상(`.env.local`, `src/brand.config.ts`, `data/`, `templates/`, `deploy.env`, `backups/`)에만 둔다.

---

## 1. 지금 상태 (2026-12-03)

원본의 기능은 전부 들어와 있고, 특정 회사에 묶인 값은 `brand.config.ts`(생성물)와 `.env.local`로 빠져 있다.

| 원본에 있던 것 | 여기서는 |
|---|---|
| 발송·예약·이미 받은 사람·리스트 제외·AI 스튜디오(미리보기 편집·코드 보기·되돌리기) 등 앱 코드 전부 | `src/` (원본 대비 빠진 동작 없음, 확인함) |
| Azure 전용 이미지 저장 | 로컬 디스크(기본)·Azure 선택, CID 첨부/호스팅 선택 (`docs/images.md`) |
| Google 로그인 전용 | 비밀번호 / Google 중 선택 (`auth.mode`) |
| KST 고정 | 시간대 라벨·오프셋 설정 (`schedule`) |
| AI 키는 env만 | 설정 → AI에서 키 등록·연결 확인 (`src/lib/ai/auth.ts`) |
| 사용 가이드(사내 문서에서 변환) | `docs/guide.md` → `npm run guide` (처음 설정·Resend·AI 연결 장 추가) |
| AI 연결 점검 스크립트 | `npm run ai:smoke` (`scripts/ai-smoke.mjs`) |
| 사내 서버 배포 스크립트 | `scripts/deploy.sh` + `deploy.env.example` (아무 SSH 서버 + systemd + Caddy) |
| 결정 사항·문구 원칙(대화 기록에만 있던 것) | `docs/decisions.md` |
| 독립 검증에서 보류한 것 | 아래 4절 |

**의도적으로 안 가져온 것:** 원본의 운영 데이터(리스트·발송 기록·수신거부 목록·발신자), 원본의 이메일들(`templates/`),
비밀값 파일, 사내 서버 주소·도메인, 원본 브랜드가 찍힌 가이드 스크린샷. 앱 동작과 무관하다.

**확인한 것 (2026-12-03):**

| 항목 | 결과 |
|---|---|
| `npx tsc --noEmit` | 통과 |
| `npm test` | 26개 파일, 214개 통과 |
| `npm run build` | 통과 |
| 실행(`next start`, 비밀번호 모드) | 로그인 200, 메인·스튜디오·가이드·주요 API 200, 로그인 없이 API 401 |
| `scripts/deploy.sh` | 가짜 서버로 7가지 확인: 정상 배포 / 30분 안 예약 시 묻고 멈춤 / 커밋 안 한 변경 거부 / push 안 한 커밋 거부 / 빌드 실패 시 이전 커밋으로 되돌림 / 백업 / 서버 설정 파일 없으면 거부 |

**확인 못 한 것:** 실제 Resend 발송(키 없음), `npm run ai:smoke` 실제 호출(문법만 확인), 실서버 배포.

---

## 2. 새 노트북에서 시작하기

```bash
git clone https://github.com/junsangyooo/resend-blast.git
cd resend-blast
npm install
npm run init      # 대화형: src/brand.config.ts + .env.local 생성 (2단계 작업이 끝나면 앱 안 설정으로 바뀐다)
npm run dev       # http://localhost:3001
npm test
```

- Node 20 (`.nvmrc`). dev 서버를 켠 채로 `npm run build` 하지 않는다 — 둘이 `.next/`를 같이 써서 dev가 500을 낸다.
- 새 세션 첫 마디 예시: "HANDOFF.md 읽고 3절(앱 안에서 설정) 1단계부터 진행해줘".

---

## 3. 다음 작업: 앱 안에서 설정 (1순위)

### 목표
누구든 서버에 올리고 처음 접속하면 **설정 화면**에서 이름·색·로고·발신 도메인·Resend 키·로그인 방식·AI 키를 넣고 바로 쓴다.
`npm run init`이나 파일 편집이 필요 없어야 한다. 운영자 본인도 자기 사업에 이걸로 쓴다.

### 지금 구조에서 걸리는 곳

1. **`src/brand.config.ts`는 빌드 때 묶이는 TS 모듈이다.** 클라이언트 컴포넌트도 직접 import 해서 값이 번들에 박힌다.
   바꾸려면 다시 빌드해야 한다.
   - 직접 import 하는 클라이언트 파일 8개: `app/login/page.tsx`(auth.mode, ui.login) · `app/page.tsx`(ui.headerBrand) ·
     `components/AdminSettings.tsx`(auth.loginDomain/senderDomain) · `components/KstDateTimeInput.tsx` ·
     `components/SendForm.tsx`(auth.mode/senderDomain) · `components/studio/FooterBar.tsx`(email.defaultInquiry) ·
     `components/studio/LogoPanel.tsx`(email.headerLogo) · `components/studio/PreviewEditor.tsx`(email.surfaces, ui.appAccent)
   - 공용 라이브러리를 거쳐 들어가는 것: `lib/blocks.ts`(이메일 색·로고·소셜·푸터), `lib/kst.ts`(시간대).
     이 둘을 클라이언트에서 쓰는 곳: SendForm · ConfirmSendModal · ScheduledSends · ListEditor · TrackingSidebar ·
     KstDateTimeInput · studio/LogoPanel · studio/FooterBar · app/studio/page.tsx
   - 서버만 쓰는 곳: api/ai/compose · api/auth/password · api/config · api/(un|re)subscribe · app/layout.tsx · app/guide ·
     lib/admins · lib/ai/(auth|prompt|examples) · lib/config · lib/google · lib/logos · lib/send-runner · lib/senders ·
     lib/storage/* · lib/templates · lib/transactional · lib/unsubscribe
   - `auth.mode`·`loginDomain`을 env가 아니라 상수로 둔 이유가 "서버/클라이언트 값이 달라 hydration 깨짐"이었다.
     런타임 설정으로 옮기면 **서버가 읽은 값을 레이아웃에서 클라이언트로 내려주는 방식**이라 이 문제는 같이 풀린다.
2. **비밀값은 `process.env`에서 읽고, 프로세스 시작 때만 읽힌다.** 읽는 파일: `lib/config.ts`, `lib/session.ts`, `lib/google.ts`,
   `lib/transactional.ts`, `lib/unsubscribe.ts`, `lib/send-runner.ts`, `lib/storage/adapters/azure.ts`, `lib/ai/auth.ts`,
   `app/api/send`, `app/api/sends/[id]`, `app/api/webhooks/resend`, `app/api/auth/*`, `instrumentation.ts`.
   변수 목록은 `AGENTS.md` 표.
3. **미들웨어는 Edge 런타임이라 파일을 못 읽는다.** 세션 서명 키(`AUTH_SESSION_SECRET`)는 설정 화면으로 옮길 수 없다.
   → 처음 실행 때 자동 생성해 `.env.local`에 쓰고(이미 init 마법사가 하는 일) 사용자에게는 안 보이게 두는 쪽이 단순하다.
   Next 15.5+ 로 올리면 Node 런타임 미들웨어가 가능하지만 업그레이드 범위가 크다.

### 이미 있는 본보기
설정 → AI 가 그대로 패턴이다: 서버 파일(`data/ai-settings.json`, 권한 0600)에 저장, 화면에는 끝 4자리만, 쓰기 전용,
**연결 확인**으로 실제 호출 한 번, 우선순위 = 설정 화면 값 → env → 기본값. (`src/lib/ai/auth.ts`, `src/components/AiSettings.tsx`,
`src/app/api/ai/settings/route.ts`) 입력 검증·색 테마는 init 마법사 것을 재사용한다(`scripts/init/validate.mjs`, `themes.mjs`).

### 제안하는 순서 (작게 먼저)
1. **설정 저장소**: `data/settings.json`(공개돼도 되는 브랜드 값) + `data/secrets.json`(0600, 쓰기 전용).
   `getBrand()` / `getSecret(name)` 서버 함수 — 파일 값 → 기존 `brand.config.ts`·env 순으로 폴백(기존 설치가 안 깨지게).
   저장하면 메모리 캐시를 비운다. 테스트부터.
2. **서버 코드 전환**: 위 "서버만 쓰는 곳"을 `getBrand()`/`getSecret()`으로. `process.env` 직접 읽기를 한 곳으로 모은다.
3. **클라이언트 전환**: 루트 레이아웃(서버 컴포넌트)이 `getBrand()`의 공개 부분을 `<BrandProvider>`로 내려주고,
   클라이언트 8개 파일은 `useBrand()`로 읽는다. `lib/blocks.ts`·`lib/kst.ts`는 brand를 인자로 받게 바꾼다(순수 함수 유지 → 기존 테스트 활용).
   앱 색(`--brand` 등)은 이미 layout에서 CSS 변수로 넣고 있으니 그대로 런타임 값으로.
4. **첫 실행 화면 `/setup`**: 설정이 비어 있으면 미들웨어가 `/setup`으로 보낸다.
   보안: 아직 로그인 계정이 없으므로 **설정 토큰**(첫 실행 때 서버 로그에 출력, 또는 `SETUP_TOKEN` env)을 입력해야 진행.
   단계: 운영자 계정(이메일·비밀번호) → 이름·색·로고 → Resend 키 + 발신 도메인(Resend API로 도메인 목록을 읽어 verified 확인)
   → (선택) AI 키 → (선택) Google 로그인 → 완료 후 로그인 화면.
5. **설정 탭 "브랜드" / "연결"**(관리자만): 같은 항목을 나중에 고치는 곳. Resend·Google·스토리지 키는 AI 탭과 같은 방식.
6. **init 마법사 정리**: CLI 대안으로 남길지 지울지 결정. 문서(`README`, `docs/setup.md`, `docs/white-label.md`, `docs/brand-config.md`,
   `docs/guide.md` 처음 설정 장) 갱신 → `npm run guide`.
7. 이후: Docker 이미지 같은 한 번에 올리는 배포 방법.

### 정해야 할 것 (진행하며 사용자에게 확인)
- 비밀번호 모드의 계정: 지금은 운영자 1명(`ACCESS_PASSWORD`). 설정 화면에서 여러 명을 만들게 할지.
- 화면 언어: 지금 한국어만. 해외 사용자까지 볼지.
- 시간대: 지금 고정 오프셋이라 서머타임 지역은 반년 동안 1시간 틀린다. IANA 시간대(`America/New_York`)로 바꿀지.

---

## 4. 남은 이슈 (보류해 둔 것)

| 항목 | 지금 | 메모 |
|---|---|---|
| 복제본을 "이미 받은 사람" 검사에서 원본과 같게 볼지 | 새 이메일로 취급 | 정책 결정 필요 |
| 수신거부 직접 추가 권한 | 누구나 (해제는 관리자) | 정책 결정 필요 |
| 같은 사람의 예약 2건이 동시에 실행될 때 한도 | 각자 계산 | 드묾. 필요하면 실행 직렬화 |
| 스케줄러가 15초마다 발송 기록 전체를 읽음 | 수십 건이라 문제 없음 | 기록이 쌓이면 대기 예약 인덱스 |
| 발송 기록 보존 기간·페이지 나누기 | 없음 | 쌓이면 도입 |
| 세션 즉시 무효화 | 7일 만료 | Edge 미들웨어 제약. 급하면 세션 키 교체 |
| 첨부파일 발송 | 없음 | 별도 단계 |
| Outlook 버튼 VML 대체 | 없음 | 실기기 확인 후 |
| 처음 쓰는 사람 안내(빈 화면), 이메일·리스트 검색/정렬, 모달 포커스 가두기 | 없음 | 3절 작업 뒤 |

---

## 5. 운영 메모 (원본 운영에서 배운 것)

- **서버가 운영 데이터의 원본이다.** `data/`, `templates/`는 git에 없다. 로컬에서 만든 리스트를 배포로 올리지 않는다 —
  서버 화면에서 만들거나 파일을 직접 복사한다. 백업은 `scripts/deploy.sh backup`(서버 → `backups/`).
- **재시작하면 그 사이 예약은 실행되지 않는다(`missed`).** `deploy.sh`가 진행 중 발송·30분 안 예약을 보여 주고 묻는다.
- **`.env.local`은 서비스 시작 때만 읽힌다.** 값을 바꾸면 재시작.
- 배포 뒤 화면이 깨지면 대개 옛 빌드를 문 프로세스 → `deploy.sh`가 새 CSS 파일 응답(200)으로 잡는다.
- 서버 접속은 IP 대신 DNS·Tailscale 이름. 다른 네트워크에서 배포가 깨진다.
- Caddy 뒤에서는 `flush_interval -1` — 발송 진행 스트림(NDJSON)이 버퍼에 막히지 않게.
- cloudflared 터널을 쓰면 SIGHUP은 다시 읽기가 아니라 종료다. `Restart=on-failure`면 살아나지 않는다.
- Resend: 초당 한도가 낮아 발송 간격 기본 220ms(`SEND_MIN_GAP_MS`), 429·5xx는 1회 재시도. 라이브 상태 조회는 동시 6건 + 5초 캐시.
  발신 도메인 SPF·DKIM 인증 없이는 스팸함 행. 웹훅 서명 키가 없으면 열람·반송 기록이 남지 않는다. (`docs/resend.md`)
- 가이드 스크린샷은 가짜 브랜드(Acme)와 `example.com` 명단을 넣은 시험 서버에서 찍는다. 실제 이름·주소가 찍히지 않게.
- 큰 변경을 넘기기 전에는 새 맥락의 검토자 1명에게 "실행하면 깨지거나 정한 규칙과 다르게 동작하는 곳"을 찾게 했다.
  지금까지 3회, 막는 지적은 전부 고쳤다.
