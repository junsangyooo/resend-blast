# Linux server: web app with HTTPS

The web app runs on your own Linux server: one container for the app (no published port) behind Caddy,
which serves HTTPS on ports 80 and 443 and gets and renews the certificate itself.

If another web server such as nginx already uses ports 80 and 443 on the server, Caddy cannot start there:
install with `./install.sh --behind-proxy` instead and let that server forward to the app (see
[Behind nginx or another web server](#behind-nginx-or-another-web-server)).

## Requirements

- A Linux server (x86-64 or arm64) with a public IP address; 1 GB of memory is enough.
- Docker Engine 23 or later with the Compose plugin (`docker compose version` works), and `openssl`.
- A subdomain you control, for example `mail.example.com`.
- Incoming TCP 80, TCP 443 and UDP 443 allowed (see Firewall). Behind your own web server: whatever it
  already needs.

## Release tarball

Build it on any machine with the repository (Node.js 22+, Corepack):

```sh
pnpm install
pnpm release:linux        # → release/linux/email-blast-server-<version>.tar.gz
```

Contents of `email-blast-server-<version>/`:

| Path | What |
|---|---|
| `install.sh`, `update.sh`, `backup.sh` | Install or start, update, back up |
| `docker-compose.yml`, `Caddyfile`, `.env.example` | The two services and their settings |
| `docker-compose.behind-proxy.yml` | Behind another web server: no Caddy, the app on `127.0.0.1` |
| `Dockerfile`, `.dockerignore` | Image build (`APP_FROM=prebuilt`) |
| `app/` | The built app: `dist/server.mjs`, `ui/`, `resources/` (Worker bundle, D1 migrations, agent CLI) |
| `VERSION` | Release version |

The tarball carries the app already built, so the server compiles nothing: the image build pulls
`node:22-slim` for the server's own architecture and copies `app/` into it. That takes seconds, needs no
npm access, and does not run out of memory on a small server. (A saved image would be tied to one CPU
architecture and several times larger.) To build the image from source instead, from a repository
checkout: `docker build -f apps/server/Dockerfile -t email-blast-server .`

## DNS

Create an **A record** for the subdomain pointing at the server's public IPv4 address (and an AAAA record if
the server has public IPv6). In Cloudflare, set the proxy status to **DNS only** (grey cloud):

- Caddy's certificate challenges reach the server directly, so automatic HTTPS works as is.
- The app sees the real visitor address, which its sign-in limit (10 failures per 10 minutes per address)
  relies on. The shipped Caddyfile assumes visitors connect directly and drops any `CF-Connecting-IP`
  header.

## Firewall

Allow incoming TCP 80 (certificate challenge, redirect to HTTPS), TCP 443 (HTTPS) and UDP 443 (HTTP/3)
both in the cloud provider's network rules and on the server, for example with ufw:

```sh
sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 443/udp
```

Ports published by Docker bypass ufw rules, so 80 and 443 are reachable once Caddy runs. The app's port
3000 is not published at all (behind another web server: on `127.0.0.1` only); keep SSH open before enabling
ufw.

## Install

```sh
tar -xzf email-blast-server-<version>.tar.gz
sudo mv email-blast-server-<version> /opt/email-blast    # any folder; updates replace files in place
cd /opt/email-blast
sudo ./install.sh         # sudo only if your user is not in the docker group
```

`install.sh` checks Docker and Compose, asks for the subdomain, who serves HTTPS (Caddy, the default, or
another web server that already uses ports 80 and 443) and a sign-in password (12+ characters, not shown
while typing), generates `SESSION_SECRET` with `openssl rand -hex 32`, writes `.env` with mode 600, and runs
`docker compose up -d --build`. Running it again keeps the existing settings, the mode included, and only
restarts.

Then open `https://<subdomain>`, sign in with the password, and follow the setup screen.

## HTTPS

Caddy requests a certificate from a public ACME certificate authority (Let's Encrypt or ZeroSSL) as soon
as it starts and the subdomain resolves to the server, renews it automatically, and keeps it in the
`caddy_data` volume. Watch it with `docker compose logs -f caddy`. If DNS is wrong, fix it first: repeated
failed attempts hit the certificate authority's rate limits.

Behind another web server, that server's certificate is used and Caddy does not run.

## Behind nginx or another web server

When nginx (or Apache, Traefik, another Caddy) on the server already serves other sites on ports 80 and 443,
leave Caddy out and let that server forward the subdomain to the app:

```sh
sudo ./install.sh --behind-proxy          # app on 127.0.0.1:3000
sudo ./install.sh --behind-proxy 3005     # another port, if 3000 is taken
```

On a first install with a terminal, `./install.sh` without the option asks the same question. The mode is
saved in `.env` (`PROXY_MODE=external`, `APP_PORT`, and `COMPOSE_FILE`, which makes every `docker compose`
command in the folder also read `docker-compose.behind-proxy.yml`). Then:

- no Caddy container, and nothing of this install listens on ports 80 or 443;
- the app is published on `127.0.0.1:<port>` only, so your web server on the same machine reaches it and
  nothing else does (nginx itself must run on the host, not in another container);
- the app still has `TRUST_PROXY=1`, `PUBLIC_ORIGIN=https://<DOMAIN>` and `SECURE_COOKIES=1`: open it at
  `https://<DOMAIN>` through your web server, never at the port.

Keep the port on `127.0.0.1`. The app takes the visitor address from the last `X-Forwarded-For` entry, which
your web server writes. A port reachable from outside would let anyone send their own `X-Forwarded-For` and
pick the address the sign-in limit counts, and it would serve plain HTTP. (Docker-published ports bypass
ufw, so a firewall rule would not cover it.)

An nginx site for the subdomain, for example `/etc/nginx/sites-available/mail.example.com`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name mail.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name mail.example.com;

    # Placeholders: the certificate from your existing setup, for example certbot.
    ssl_certificate     /etc/letsencrypt/live/mail.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/mail.example.com/privkey.pem;

    # Sending a mail carries its attachments: up to 10 MB of files, about 14 MB once encoded.
    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # Setup progress and the AI chat arrive as a stream, with pauses of minutes at most.
        proxy_buffering off;
        proxy_read_timeout 15m;
    }
}
```

Enable it (`sudo ln -s /etc/nginx/sites-available/mail.example.com /etc/nginx/sites-enabled/`), then
`sudo nginx -t && sudo systemctl reload nginx`. Notes on the lines:

| Line | Why |
|---|---|
| `proxy_pass http://127.0.0.1:3000` | The port given to `--behind-proxy` (`APP_PORT` in `.env`) |
| `X-Forwarded-For $proxy_add_x_forwarded_for` | Appends the address nginx sees, which the app reads as the visitor. Without the line, nginx passes on whatever `X-Forwarded-For` the visitor sent |
| `client_max_body_size 20m` | nginx refuses bodies over 1 MB by default. The largest request is sending a mail: attachments are capped at 10 MB in total and travel base64-encoded (about 14 MB) |
| `proxy_buffering off`, `proxy_read_timeout 15m` | Setup and the AI chat answer as a stream of lines (NDJSON); buffered, they would show nothing until the end, and nginx's default 60-second wait would cut a long AI step |
| No `Upgrade` / `Connection` headers | The app uses no WebSockets, so the usual WebSocket lines are not needed |

If certificates renew over port 80 (`certbot --webroot`), keep the challenge `location
/.well-known/acme-challenge/` in the port-80 block ahead of the redirect. Keep the DNS record "DNS only" as in
[DNS](#dns): behind the Cloudflare proxy, the address nginx sees is Cloudflare's, unless nginx restores the
visitor address (`set_real_ip_from` for Cloudflare's ranges and `real_ip_header CF-Connecting-IP`).

Switch modes later, without signing anyone out:

- To another web server: run `./install.sh --behind-proxy [port]` first. It removes the Caddy container,
  which frees ports 80 and 443 (its certificates stay in the `caddy_data` volume), and publishes the app on
  `127.0.0.1`; then set up the other server.
- Back to Caddy: free ports 80 and 443 (remove the site from the other server or stop it), then run
  `./install.sh --caddy`.
- `./install.sh --reconfigure` also asks for the mode again, with the current one as the default.

## Settings

`.env` (mode 600) next to `docker-compose.yml`:

| Key | Meaning |
|---|---|
| `DOMAIN` | Subdomain served by Caddy (or your web server) |
| `ACCESS_PASSWORD` | Sign-in password; changing it signs everyone out |
| `SESSION_SECRET` | Signs the session cookie; changing it signs everyone out |
| `SECURE_COOKIES` | `1`: cookie only over HTTPS (keep it) |
| `WORKER_URL`, `WORKER_TOKEN` | Optional: use a Worker set up elsewhere instead of the setup screen |
| `PROXY_MODE` | `caddy` (default when unset) or `external` (behind another web server); change it with `./install.sh --caddy` or `--behind-proxy` |
| `APP_PORT` | `external` only: the port on `127.0.0.1` (default 3000) |
| `COMPOSE_FILE` | `external` only: `docker-compose.yml:docker-compose.behind-proxy.yml`, written by `install.sh` |

`docker-compose.yml` also gives the app `PUBLIC_ORIGIN=https://<DOMAIN>`: a request that changes something
(sign-in, saving, sending) is refused unless it comes from a page on that address.

- Change the subdomain or password: `./install.sh --reconfigure` (also renews `SESSION_SECRET`).
- Change who serves HTTPS: `./install.sh --caddy` or `./install.sh --behind-proxy [port]` (everyone stays
  signed in; see [Behind nginx or another web server](#behind-nginx-or-another-web-server)).
- After editing `.env` by hand: `docker compose up -d`.

## Updates

```sh
./update.sh /path/to/email-blast-server-<new version>.tar.gz
```

It runs `backup.sh`, replaces this folder's files with the new release (keeping `.env`, `backups/` and the
volumes), pulls the current `caddy:2`, rebuilds the app on the current `node:22-slim`, and recreates both
containers. Behind another web server it keeps that mode: no Caddy pull, and only the app container.
`./update.sh` without a file only refreshes the base images, which picks up security fixes; running it
monthly is reasonable.

## Backups

```sh
./backup.sh               # → backups/email-blast-data-<UTC time>.tar.gz
```

The file holds the app's data volume: the Cloudflare connection, keys and settings. It contains secrets, so
it is created with mode 600. Copy it off the server together with `.env`. A daily cron entry:

```
17 3 * * *  cd /opt/email-blast && ./backup.sh >/dev/null
```

Restore a backup:

```sh
docker compose stop app
docker compose run --rm --no-deps -T --entrypoint sh app \
  -c 'find /data -mindepth 1 -delete && tar -xzf - -C /data' < backups/email-blast-data-<time>.tar.gz
docker compose start app
```

## Operating

| Task | Command |
|---|---|
| Status (app shows `healthy` when `/app-config` answers) | `docker compose ps` |
| App log | `docker compose logs -f app` |
| Stop / start | `docker compose stop` / `docker compose start` |
| Remove containers, keep data and certificates | `docker compose down` |
| Remove everything including data | `docker compose down -v` |
