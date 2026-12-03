#!/bin/bash
# Deploy to a single Linux host over SSH (git pull → npm ci → build → systemd restart),
# with a pre-flight check for imminent scheduled sends, automatic rollback and a post-deploy check.
#
#   scripts/deploy.sh            deploy origin/<branch> to the server
#   scripts/deploy.sh backup     copy the server's data/ + templates/ to ./backups/<timestamp>/
#   scripts/deploy.sh logs       follow the service log
#   scripts/deploy.sh status     service status
#   scripts/deploy.sh init       print the one-time server setup (systemd unit, Caddy, sudoers)
#
# Settings come from ./deploy.env (gitignored; copy deploy.env.example) or the environment:
#   DEPLOY_HOST     ssh target, e.g. ubuntu@my-server (use a DNS / Tailscale name, not a LAN IP)
#   DEPLOY_DIR      app directory on the server, e.g. /home/ubuntu/resend-blast
#   DEPLOY_SERVICE  systemd service name (default: email-blast)
#   DEPLOY_URL      public URL, e.g. https://mail.example.com
#   DEPLOY_BRANCH   branch to deploy (default: main)
#
# What stays on the server across deploys: .env.local, src/brand.config.ts, data/, templates/
# (all gitignored — git reset / git clean without -x never touch them).
# Set FORCE=1 to skip the scheduled-send prompt.

set -euo pipefail
cd "$(dirname "$0")/.."

[ -f deploy.env ] && set -a && . ./deploy.env && set +a
HOST="${DEPLOY_HOST:-}"
DIR="${DEPLOY_DIR:-}"
SERVICE="${DEPLOY_SERVICE:-email-blast}"
URL="${DEPLOY_URL:-}"
BRANCH="${DEPLOY_BRANCH:-main}"
LOCK_DIR="${TMPDIR:-/tmp}/resend-blast-deploy.lock.d"

need() {
  local missing=""
  for v in "$@"; do [ -n "${!v}" ] || missing="$missing DEPLOY_$v"; done
  if [ -n "$missing" ]; then
    echo "✗ missing setting:$missing — copy deploy.env.example to deploy.env and fill it in"
    exit 1
  fi
}

# Prevent concurrent deploys (mkdir is atomic on macOS and Linux).
acquire_lock() {
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    OLD_PID=$(cat "$LOCK_DIR/pid" 2>/dev/null || echo "")
    if [ -n "$OLD_PID" ] && ! kill -0 "$OLD_PID" 2>/dev/null; then
      rm -rf "$LOCK_DIR" && mkdir "$LOCK_DIR"
    else
      echo "✗ another deploy is running (PID ${OLD_PID:-?}). Force: rm -rf $LOCK_DIR"
      exit 1
    fi
  fi
  echo $$ > "$LOCK_DIR/pid"
  trap 'rm -rf "$LOCK_DIR"' EXIT
}

# Restarting stops the in-process scheduler; a schedule whose time passes while the app is down
# is NOT run (it becomes "missed"). List running sends and schedules due within 30 minutes.
preflight_schedules() {
  ssh "$HOST" "cd $DIR && node -e '
    const fs=require(\"fs\"),p=\"data/sends\";const out=[];const now=Date.now();
    if(fs.existsSync(p))for(const f of fs.readdirSync(p)){if(!f.endsWith(\".json\"))continue;
      try{const r=JSON.parse(fs.readFileSync(p+\"/\"+f,\"utf8\"));const name=r.templateTitle||r.templateName||f;
        if(r.status===\"running\")out.push(\"running send: \"+name);
        if(r.status===\"scheduled\"&&r.scheduledAt){const t=new Date(r.scheduledAt).getTime();
          if(t-now<30*60*1000)out.push(\"schedule due \"+new Date(t).toISOString()+\": \"+name);}}catch{}}
    console.log(out.join(\"\\n\"));'" 2>/dev/null || true
}

case "${1:-deploy}" in
  init)
    need HOST DIR URL
    DOMAIN="${URL#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
    USER_PART="${HOST%@*}"; [ "$USER_PART" = "$HOST" ] && USER_PART="\$USER"
    cat <<EOF
One-time server setup (run on the server):

  # 0) code + config
  git clone <your-repo-url> $DIR && cd $DIR
  npm ci && npm run init          # writes src/brand.config.ts + .env.local on the server

  # 1) systemd unit
  sudo tee /etc/systemd/system/$SERVICE.service > /dev/null <<'UNIT'
  [Unit]
  Description=Email Blast (Next.js)
  After=network.target

  [Service]
  Type=simple
  User=$USER_PART
  WorkingDirectory=$DIR
  Environment=NODE_ENV=production
  Environment=PORT=3001
  EnvironmentFile=$DIR/.env.local
  ExecStart=/usr/bin/npm start
  Restart=on-failure
  RestartSec=5

  [Install]
  WantedBy=multi-user.target
  UNIT
  sudo systemctl daemon-reload && sudo systemctl enable --now $SERVICE

  # 2) Caddy reverse proxy (automatic HTTPS; point the DNS A record at the server first)
  sudo tee -a /etc/caddy/Caddyfile > /dev/null <<'CADDY'

  $DOMAIN {
      encode gzip
      reverse_proxy 127.0.0.1:3001 {
          flush_interval -1
      }
  }
  CADDY
  sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy

  # 3) let deploys restart the service without a sudo password
  echo "$USER_PART ALL=(ALL) NOPASSWD: /usr/bin/systemctl restart $SERVICE" | sudo tee /etc/sudoers.d/$SERVICE

Notes
  - ExecStart assumes npm at /usr/bin/npm; with nvm use the path from 'which npm'.
  - .env.local is read only when the service starts: restart after changing it.
  - flush_interval -1 keeps the NDJSON send-progress stream unbuffered.
EOF
    ;;

  logs)
    need HOST
    ssh -t "$HOST" "sudo journalctl -u $SERVICE -n 100 --no-pager -f"
    ;;

  status)
    need HOST
    ssh -t "$HOST" "sudo systemctl status $SERVICE --no-pager"
    ;;

  backup)
    need HOST DIR
    DEST="backups/$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$DEST"
    echo "→ server data/ + templates/ → $DEST"
    rsync -a --exclude='*.tmp' "$HOST:$DIR/data/" "$DEST/data/"
    rsync -a --exclude='*.tmp' "$HOST:$DIR/templates/" "$DEST/templates/"
    echo "✓ backup done ($(du -sh "$DEST" | cut -f1)) — contains recipient addresses and the AI key; keep it private"
    ;;

  deploy)
    need HOST DIR URL
    acquire_lock

    echo "→ [1/5] local state"
    if [ -n "$(git status --porcelain)" ]; then
      echo "✗ uncommitted changes — commit (or stash) first"; exit 1
    fi
    git fetch -q origin "$BRANCH"
    if [ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/$BRANCH")" ]; then
      echo "✗ local HEAD differs from origin/$BRANCH — push (or pull) first"; exit 1
    fi

    echo "→ [2/5] server checks"
    ssh "$HOST" "test -f $DIR/.env.local && test -f $DIR/src/brand.config.ts" || {
      echo "✗ $DIR/.env.local or src/brand.config.ts missing on the server — run 'npm run init' there (see: scripts/deploy.sh init)"; exit 1; }
    RISK=$(preflight_schedules)
    if [ -n "$RISK" ] && [ "${FORCE:-0}" != "1" ]; then
      echo "⚠ sends and schedules do not run while the service restarts:"
      echo "$RISK" | sed 's/^/    /'
      read -r -p "  deploy anyway? [y/N] " ans
      [ "$ans" = "y" ] || [ "$ans" = "Y" ] || { echo "stopped."; exit 1; }
    fi
    PREV_SHA=$(ssh "$HOST" "cd $DIR && git rev-parse HEAD" 2>/dev/null || echo "")
    echo "  rollback point: ${PREV_SHA:-(none)}"

    echo "→ [3/5] server: pull + install + build + restart"
    set +e
    ssh "$HOST" "set -e; cd $DIR && git fetch -q origin && git reset -q --hard origin/$BRANCH && git clean -qfd && npm ci --no-audit --no-fund && npm run build && sudo systemctl restart $SERVICE"
    RC=$?
    set -e
    if [ $RC -ne 0 ]; then
      echo "✗ build/restart failed (rc=$RC)"
      if [ -n "$PREV_SHA" ]; then
        echo "→ rolling back to $PREV_SHA"
        ssh "$HOST" "set -e; cd $DIR && git reset -q --hard $PREV_SHA && git clean -qfd && npm ci --no-audit --no-fund && npm run build && sudo systemctl restart $SERVICE" \
          || echo "⚠ rollback failed — fix by hand (scripts/deploy.sh logs)"
      fi
      exit 1
    fi

    echo "→ [4/5] response check"
    sleep 3
    CODE=$(curl -s -o /dev/null -w "%{http_code}" "$URL/login")
    if [ "$CODE" != "200" ] && [ "$CODE" != "307" ]; then
      echo "⚠ $URL/login → HTTP $CODE — check: scripts/deploy.sh logs"; exit 1
    fi
    # A stale process serving an old build returns 404 for the new CSS bundle.
    CSS=$(curl -s "$URL/login" | grep -oE '/_next/static/css/[^"]+\.css' | head -1 || true)
    if [ -n "$CSS" ]; then
      CSSCODE=$(curl -s -o /dev/null -w "%{http_code}" "$URL$CSS")
      if [ "$CSSCODE" != "200" ]; then
        echo "⚠ $CSS → HTTP $CSSCODE (old build still running) — restarting once"
        ssh "$HOST" "sudo systemctl restart $SERVICE"; exit 1
      fi
    fi

    echo "→ [5/5] health check"
    HCODE=$(curl -s -o /dev/null -w "%{http_code}" "$URL/api/health")
    if [ "$HCODE" != "200" ]; then
      echo "⚠ /api/health → HTTP $HCODE — check: scripts/deploy.sh logs"; exit 1
    fi
    echo "✓ deployed $(git rev-parse --short HEAD) · $URL · login $CODE · CSS ok · health 200"
    ;;

  *)
    echo "usage: scripts/deploy.sh [deploy|backup|logs|status|init]"
    exit 1
    ;;
esac
