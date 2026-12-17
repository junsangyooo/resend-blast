#!/bin/sh
# Back up the app's data volume (Cloudflare connection, keys, settings) to
# backups/email-blast-data-<UTC time>.tar.gz. The file contains secrets, so it is created with mode 600.
# Keep a copy of .env too (password and session secret). Restore: docs/install/linux-server.md.
set -eu
cd "$(dirname "$0")"

die() {
	printf 'Error: %s\n' "$*" >&2
	exit 1
}

[ -f .env ] || die ".env is missing: run ./install.sh first"
command -v docker >/dev/null 2>&1 || die "Docker is not installed"
docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is missing ('docker compose' must work)"

umask 077
mkdir -p backups
file=backups/email-blast-data-$(date -u +%Y%m%d-%H%M%SZ).tar.gz
# tar runs inside the app image (as user node, who owns /data) and streams to this host file.
if ! docker compose run --rm --no-deps -T --entrypoint tar app -czf - -C /data . >"$file" || [ ! -s "$file" ]; then
	rm -f "$file"
	die "backup failed (no file written)"
fi
echo "Backup written: $(pwd)/$file ($(wc -c <"$file" | tr -d ' ') bytes)"
