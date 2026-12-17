# AGENTS.md — Email Blast

This repository is **public**: never commit real keys, recipient data, real mail, real domains, or a specific
company's identity. Examples use reserved names only (RFC 2606/6761): `example.com`, `example.net`,
`example.org`, `*.example`, `*.test`.

Start a new session with [HANDOFF.md](HANDOFF.md) (state and next steps). How the parts fit:
[docs/architecture.md](docs/architecture.md). Running and installing: [README.md](README.md).

## Rules

- Present a plan and get confirmation before deploying, touching a real Cloudflare account, sending real mail,
  or running anything that costs money (AI API calls, subscription CLI calls). Local code, tests and local
  `wrangler dev` are fine.
- Never hardcode secrets. Worker secrets are written by the host through the Cloudflare API; local values go in
  `apps/worker/.dev.vars` (gitignored); the Linux server reads `deploy/linux/.env` (mode 600).
- Errors are not "empty": every fetch distinguishes data, an empty result, and a failure with retry.
- Screen copy is ko/en per feature in `packages/ui/src/features/<feature>/copy.ts` (shell copy in
  `app/copy.ts`). Compact nouns and industry terms first; no sentences ending in 요/니다 on screens;
  '답장' (never '회신').
- The Worker never parses mail bodies (10 ms CPU on the free plan). The first client that lists or opens a
  message parses the raw source and writes back preview and attachments (`POST /api/messages/:id/parsed`,
  device token only).
- Mail HTML is untrusted: keep the iframe `sandbox` without `allow-scripts`, keep the srcdoc CSP, and load no
  remote resource before the person allows it. Template and approval previews follow the same rule.
- One domain or many: the app does not change; a domain is one more filter (`our_domain` on every message).
  Subdomain catch-all and other Cloudflare accounts are out of scope.
- Setup keeps what already works: existing routing rules stay unless the person moves them, the previous
  catch-all is remembered and restored when a domain is removed.
- Do not build features that evade Cloudflare or Resend sending limits.
- Shared constants and validators live once, in `packages/api` (`limits.ts`, `validators.ts`) or
  `packages/core`; other packages import them.

## Checks before reporting done

```bash
pnpm typecheck                         # all packages (noUnusedLocals/Parameters on)
pnpm test                              # every package; the Worker runs in workerd (@cloudflare/vitest-plugin)
pnpm --filter @email-blast/ui build
```

Look at changed screens: `node apps/desktop/scripts/capture.mjs <out.png>` renders the built UI in Electron
(`EMAIL_BLAST_API_BASE`/`EMAIL_BLAST_API_TOKEN`, or `EMAIL_BLAST_UI_URL` for a web server;
`EMAIL_BLAST_CAPTURE_JS` runs a script first; `EMAIL_BLAST_LANG=ko|en`). Setup and settings screens against
fake Cloudflare/Resend answers: `apps/server/scripts/preview-setup.ts`.

## Where things are

| What | Where |
|---|---|
| D1 schema | `apps/worker/migrations/0001_init.sql` (not released yet, so edited in place; after the first release add numbered files only) |
| Receiving | `apps/worker/src/mail/receive.ts` (raw → R2, header facts → D1, threading, dedupe), `mail/headers.ts` |
| Worker routes and services | `apps/worker/src/routes/*` (one router per feature), `services/*` (mailer, sends, compose, approvals, alerts, AI, notify) |
| Auth and scopes | `apps/worker/src/lib/auth.ts` (`requireScope`), audit in `lib/audit.ts` |
| Webhooks | `apps/worker/src/hooks/{resend,telegram,discord}.ts` |
| Crons | `packages/core/src/crons.ts` (a test checks `wrangler.jsonc` matches), `apps/worker/src/cron.ts` |
| Contract | `packages/api/src/types/*`, clients in `src/client/*` |
| Host (desktop + server) | `packages/host/src` (`app.ts`, `routes/*`, setup in `setup/*`, secrets in `keys.ts`) |
| Screens | `packages/ui/src/features/<feature>/`, shell in `app/`, primitives in `components/ui/` |
| Desktop shell | `apps/desktop/src/main.ts` (app:// protocol, safeStorage, permission handler, external links) |
| Linux web app | `apps/server/src/app.ts` (sign-in, rate limit, origin check, sessions), `deploy/linux/` |
| Agents | `packages/agent/src` (tool catalog, MCP stdio server, CLI) |
| AI | `packages/ai/src/kit` (copied provider kit; `generated/` never edited by hand), `src/tasks` |
| Releases | `scripts/release.mjs` (`mac`, `win`, `linux`), `apps/desktop/electron-builder.yml` |

Product plan, decisions, designs and Korean user guides live outside this repo (the owner's notes and Figma).
