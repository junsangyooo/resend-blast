# Email Blast

Mail for your own domains on your own Cloudflare account. Every `*@yourdomain` address lands in one inbox,
you reply from the address the mail came to, and bulk sends go out through Cloudflare Email Sending (with
caps and warnings) or through Resend when you connect it. Several domains in one Cloudflare account are
just one more filter in the same app.

Nothing goes through a server we run: mail lives in your Cloudflare account (Email Routing → Worker → D1 + R2),
and keys stay on your computer or your server.

## What it does

| Area | What |
|---|---|
| Receiving | Catch-all per domain, one inbox in arrival order, threads, labels, archive/trash/restore, search and filters, attachments, remote images blocked until allowed |
| Sending | Reply and new mail from any address of a connected domain; bulk sends to lists with templates, scheduling, suppressions and unsubscribe links; notice/ad purpose (ads only through Resend) |
| Limits | Your own daily cap on top of Cloudflare's limits; pinned warnings when a limit, storage or a connection needs attention |
| AI (optional) | Mail and reply drafts, daily briefing, an in-app chat with tools; through an API key (Anthropic, OpenAI) or a local CLI (Claude Code, Codex) |
| Notifications (optional) | Discord and Telegram: new mail, alerts, and approve/reject buttons for drafts waiting for approval |
| Agents | Scoped tokens for a CLI and an MCP server (`read`, `draft`, `send`, `lists`); sends by agents can require approval |

## Install

| Platform | Guide |
|---|---|
| macOS 13+ (Apple silicon, Intel) | [docs/install/macos.md](docs/install/macos.md) |
| Windows 10/11 (x64, Arm64) | [docs/install/windows.md](docs/install/windows.md) |
| Linux server, web app on a subdomain (Docker) | [docs/install/linux-server.md](docs/install/linux-server.md) |

Installers are built from source (`pnpm release:mac`, `release:win`, `release:linux`); they are not signed.
The first run of the app walks through connecting Cloudflare, receiving, sending, notifications and AI.

You need: a Cloudflare account whose DNS serves your domain, a payment method on that account (R2's free
tier asks for one), and for sending to anyone, Workers Paid or a Resend account.

## Develop

Node 22+ and pnpm 10 (`corepack pnpm@10.34.10 …` works without installing pnpm).

```bash
pnpm install
pnpm typecheck && pnpm test
pnpm --filter @email-blast/ui build

# Worker on http://localhost:8787 with local D1/R2
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
pnpm --filter @email-blast/worker db:migrate:local
pnpm --filter @email-blast/worker exec wrangler d1 execute DB --local --file scripts/dev-device.sql   # token "dev-token"
pnpm dev:worker
node apps/worker/scripts/seed-local.mjs      # fictional sample mail (reserved example domains)

# Screens against the local Worker
pnpm dev:ui                                  # http://localhost:5173
pnpm dev:desktop                             # Electron on the Vite dev server

# Linux web app against the local Worker
WORKER_URL=http://localhost:8787 WORKER_TOKEN=dev-token ACCESS_PASSWORD=choose-one-12+ \
  SECURE_COOKIES=0 PORT=3100 pnpm dev:server
```

Simulated incoming mail: `POST http://localhost:8787/cdn-cgi/handler/email?from=…&to=…` with the raw message
as the body. Screens with fake Cloudflare/Resend answers (setup, settings): `apps/server/scripts/preview-setup.ts`.

## Layout

```
packages/
  api/         Contract: types per feature, typed clients, shared limits and validators
  core/        Pure logic: email blocks, personalization, imports, suppression, unsubscribe, scheduling
  ai/          AI provider kit (generated/ is never edited by hand) and our AI tasks
  cloudflare/  Cloudflare REST client for setup and domains
  host/        One Hono app for desktop and server: /api proxy, setup, keys, connections, AI
  agent/       CLI and MCP server for agents
  ui/          React screens; the same build runs in the desktop app and the web app
apps/
  worker/      Cloudflare Worker: email(), /api, webhooks, cron
  desktop/     Electron shell for macOS and Windows
  server/      Node server for Linux: password sign-in, then the host
deploy/linux/  Docker Compose, Caddy, install/update/backup scripts
```

How the parts talk: [docs/architecture.md](docs/architecture.md).

## Security model

- The Worker stores only SHA-256 hashes of bearer tokens: one device token per installed app (revocable from
  another device) and scoped agent tokens. Agents cannot hold admin rights.
- Screens never see a token or key. The desktop app keeps secrets in the OS keychain (Electron `safeStorage`);
  the Linux server keeps them in a 0600 file and the browser holds only a session cookie.
- Webhooks are verified: Resend (svix HMAC), Telegram (secret header), Discord (Ed25519, approver ID).
- Mail HTML renders in a sandboxed `srcdoc` iframe without scripts; remote images stay blocked until allowed.
- No feature evades Cloudflare or Resend sending limits.

## License

Not decided yet.
