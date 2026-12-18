# Architecture

Email Blast runs in the customer's own Cloudflare account. A Worker receives mail for every address of the
connected domains, stores it, sends replies and bulk mail, and runs scheduled work. People use it through
a desktop app (macOS, Windows) or a web app on their own Linux server; agents use it through a CLI or MCP.

```
packages/
  api/         Contract: request/response types per feature (src/types/*) + typed clients (src/client/*),
               shared limits and validators (limits.ts, validators.ts)
  core/        Pure logic shared everywhere: email blocks/renderer, personalization, imports, suppression,
               unsubscribe tokens (Web Crypto), scheduling rules, cron schedule, AI prompt/extract helpers
  ai/          AI provider kit (src/kit, exported, never edited by hand: generated/) + our tasks (src/tasks)
  cloudflare/  Cloudflare REST client used by the host for setup and domains
  host/        One Hono app shared by desktop and server: /app-config, /api/* proxy, /host/* (setup, keys, AI)
  agent/       Tool catalog + MCP stdio server + CLI (bearer token, scoped)
  ui/          React screens (Vite). Same build for desktop (app://ui/) and server (https://mail.example.com/)
apps/
  worker/      Cloudflare Worker: email(), fetch() (/api, /hooks, public /u /a), scheduled()
  desktop/     Electron shell: serves ui + host over app://, keychain-encrypted secrets, no preload/IPC
  server/      Node server for Linux: password sign-in, session cookie, origin checks, then the host
```

## Request paths

- Screen → `fetch('/api/...')` → host proxy (adds the Worker token and a User-Agent) → Worker `/api/...`.
- Screen → `fetch('/host/...')` → host (Cloudflare REST, Resend/AI/Telegram/Discord keys, local AI CLIs).
- Server mode: every `/api` and `/host` call needs the session cookie; writes need a same-origin `Origin`.
- Agents (CLI/MCP) → Worker `/api/...` directly with their own scoped token (`read | draft | send | lists`; `admin`
  is for device tokens only). Marking, moving and labelling mail needs `draft`; decisions on approvals come from a
  device, or from an agent only on its own outbox items.
- Cloudflare → Worker `email()` (catch-all routing rule per domain) and `scheduled()`: sending every minute, briefing and alert checks every five minutes (two triggers, each with its own budget).
- Resend / Telegram / Discord → Worker `/hooks/{resend,telegram,discord}` (each verifies its signature/secret).

The screen never sees a token or key. The host stores secrets in the OS keychain (desktop, safeStorage)
or a 0600 file (server). Keys the Worker needs (Resend, AI, Telegram, Discord) are written as Worker
secrets by the host through the Cloudflare API, never through the Worker's own API.

## Worker layout (`apps/worker/src`)

| Path | What |
|---|---|
| `index.ts` | Handlers: fetch → `app.ts`, email → `mail/receive.ts` then `services/hooks.ts`, scheduled → `cron.ts` |
| `app.ts` | Mounts public routes, `/hooks`, auth, then every `/api` router |
| `lib/` | `env` (Hono types), `auth` (token → actor + scopes, `requireScope`), `http` (`HttpError`, `readJson`, validators), `ids`, `audit`, `settings` (JSON settings with defaults + deep merge) |
| `mail/` | Receiving (`receive.ts`), header parsing (`headers.ts`), message rows and list queries (`queries.ts`) |
| `routes/` | One router per feature: `mail compose content bulk ai notify settings agents public hooks` |
| `services/` | Work shared by routes, cron and receiving: `mailer/` (Resend + Cloudflare adapters behind `Mailer`), `compose`, `sends/` (queue, tracking), `forward`, `ai/`, `alerts`, `notify`, `approvals`, `periodic` |

Rules:
- Throw `HttpError` (or `invalid()`, `notFound()`…) from routes and services; `app.onError` writes the contract's
  error body. Every route declares its scope with `requireScope`.
- Every write an agent or the app makes is recorded with `auditStmt` in the same `db.batch`.
- Received mail: only the topmost `Authentication-Results` field, read from the raw header block, and only when its
  authserv-id is `mx.cloudflare.net`; anything else counts as unknown.
- Approvals from Telegram/Discord only when the whole outgoing mail fits the message as plain text (no HTML, no
  attachments, no forwarded original); otherwise the person approves in the app. The content hash is checked again
  right before sending; an approval without a stored hash is approved only in the app, against a hash of the draft.
- The Worker never parses mail bodies (10 ms CPU on the free plan). Screens parse and write back `/parsed`.
- Free plan budget per invocation: 10 ms CPU, 50 subrequests. Cron and queues work in small slices.
- Settings are one JSON row per section (`lib/settings.ts`). Secrets are never stored in D1.

## Data (`apps/worker/migrations/0001_init.sql`)

Mail: `domains addresses threads messages attachments labels drafts signatures`, plus `mailbox_counts` (kept by
triggers, so the polled `/mailbox` reads a few rows and answers 304 while nothing changed).
Bulk: `templates assets lists list_members suppressions sends send_recipients send_counts`.
AI and notify: `ai_usage ai_drafts briefings notifications alerts approvals`.
Agents: `api_tokens audit_log`. Plain settings: `settings`. Cron slices: `job_locks`.
A domain keeps one sending state per carrier (`domains.cf_sending`, `domains.resend_status`), so it can be ready for
Cloudflare and Resend at once; `canSendFrom` checks the state of the current sending mode. A send without a draft,
and an agent's approval request, carries an idempotency key claimed in `send_keys`: pending with a 2-minute lease while
it is being sent (409 `send_in_progress`), then sent (409 `already_sent`, kept 7 days).
Every carrier call is cut at 60s, always before the key's lease ends; a timeout keeps the key spent and answers
504 `send_unconfirmed` (the mail may have gone out). A bulk recipient whose Cloudflare call timed out is marked failed
`timeout` and is resent only by retry-failed; a Resend one stays claimed and goes again with the same batch key.
Not deployed anywhere yet, so 0001 can still change; after the first release add numbered files only.

## Cloudflare facts the design depends on

- R2 needs the account's R2 subscription (free tier, but checkout asks for a payment method): setup must say so.
- Email Sending on Workers Free delivers only to verified addresses; Workers Paid sends to anyone
  (3,000/month included). Limits come from `GET /accounts/{a}/email/sending/limits`; the host refreshes them.
- Email Routing: enabling adds and locks MX/SPF; existing rules are kept unless the person chooses to move them.
- workers.dev blocks default library User-Agents: the host always sends `email-blast/<version>`.
- The token template prefills 7 permissions as a Zone policy and an Account policy (DNS at Edit, for the Resend
  records; the dashboard shows Edit as "Write", and so does the app). Email Routing Rules is added by hand to the
  Zone policy, Email Sending and Email Routing Addresses are optional rows in the Account policy. The probe only
  reads, so a Read token where Edit is needed passes it and fails on the first write, which the screen turns into
  token-edit steps.

## Host automations (`packages/host/src/setup`)

- **Resend domain** (`resend-dns.ts`, `spf.ts`): two stages in the UI. Stage 1 changes nothing and says what will
  happen; its button creates the Resend domain (region us-east-1, fixed). Stage 2 lists the records Resend needs for
  sending; only its button writes DNS, with a fingerprint of the listed plan (the host re-plans and writes nothing
  if it differs). Rules: records are only ever added (POST), never changed or deleted; the apex MX is never
  written; names must fall inside the domain; same name and type with other content is a conflict shown with a
  copy button (TXT only for SPF-vs-SPF or a `_domainkey` name); an SPF conflict offers a merged value that is
  never written by the app; an audit row is written before every Cloudflare or Resend call; verification is
  requested only when nothing is left in conflict or failed. Resend values are unquoted at the boundary (GET
  returns TXT in quotes).
- **Local AI CLIs** (`../cli-path.ts`): the desktop reads the login shell's PATH once at startup (stdin closed,
  own process group, SIGKILL on timeout) and merges the official install directories; only absolute directories
  are kept and CLIs run by absolute path. On Windows a real `.exe` wins; an npm `.cmd` shim is reported, never run.
  The Linux server (Docker) offers AI by API key only: the image has no CLI and no browser for its login.

Research notes with sources: Cloudflare REST, packaging, notifications/Resend (kept outside the repo).

## Screens (`packages/ui/src`)

`app/` (boot, router, shell, pinned alert band), `components/ui/` (primitives), `features/<feature>/`
(screens + hooks + copy), `lib/` (api clients, query hook, i18n core, format). Copy is ko/en per feature
(`features/<feature>/copy.ts`), compact nouns, industry terms first, no 요/니다 endings.
Every step a person takes on another site (Cloudflare, a registrar, BotFather, Discord, Resend, a terminal) is
shown where it is needed with `components/StepGuide.tsx`: numbered steps, link buttons, copy buttons, and a
picture of the other site's screen with the spot to press marked (`features/<feature>/pictures/`, cropped so no
account name, email or ID shows). One link per guide where the site allows it (the token template link).
Every fetch shows data, empty, or failure with retry. Mail HTML renders only in a sandboxed srcdoc iframe
without scripts, remote images only after the person allows them.

## Security rules

- Tokens: SHA-256 hashed at rest in D1 (`api_tokens`), revocable. Each installed app has its own device token, which setup inserts through the D1 API, so a second install never replaces the first; agent tokens carry scopes.
- Webhooks: Resend (svix HMAC, 5 min tolerance, id dedupe), Telegram (secret header), Discord (Ed25519).
- Public routes (`/u/:token`, `/a/:id`) validate input and never reveal whether an address exists.
- Server: password + HttpOnly SameSite=Lax cookie, 10 failures per 10 min per IP, Origin check on writes, CSP.
- Desktop: contextIsolation, sandbox, no node in renderer, no preload, external links only http/https/mailto.
- No feature that evades Cloudflare or Resend sending limits.
