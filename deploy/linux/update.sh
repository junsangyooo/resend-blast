#!/bin/sh
# Update the Email Blast web app. .env (the mode included) and the data volume are kept.
#   ./update.sh /path/to/email-blast-server-<version>.tar.gz   back up, replace this folder's files, rebuild
#   ./update.sh                                               rebuild on the latest base images (security fixes)
set -eu

die() {
	printf 'Error: %s\n' "$*" >&2
	exit 1
}

[ $# -le 1 ] || die "usage: ./update.sh [email-blast-server-<version>.tar.gz]"
tarball=
if [ $# -eq 1 ]; then
	[ -f "$1" ] || die "no such file: $1"
	tarball=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
fi
cd "$(dirname "$0")"

[ -f .env ] || die ".env is missing: run ./install.sh first"
command -v docker >/dev/null 2>&1 || die "Docker is not installed"
docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is missing ('docker compose' must work)"
docker info >/dev/null 2>&1 || die "cannot reach the Docker daemon: start Docker, or run this script with sudo"

# Value of KEY in .env without surrounding quotes; empty when unset.
env_get() {
	sed -n "s/^$1=//p" .env | tail -n 1 | sed "s/^'\(.*\)'\$/\1/; s/^\"\(.*\)\"\$/\1/"
}
# Who serves HTTPS, as install.sh stored it. Behind another web server, COMPOSE_FILE in .env leaves Caddy out.
mode=$(env_get PROXY_MODE)
case ${mode:-caddy} in
caddy) ;;
external)
	case $(env_get COMPOSE_FILE) in
	*docker-compose.behind-proxy.yml*) ;;
	*) die ".env says PROXY_MODE=external but COMPOSE_FILE does not list docker-compose.behind-proxy.yml: run ./install.sh first" ;;
	esac
	;;
*) die "PROXY_MODE in .env is '$mode': run ./install.sh --caddy or ./install.sh --behind-proxy" ;;
esac

before=$(cat VERSION 2>/dev/null || echo unknown)
if [ -n "$tarball" ]; then
	tmp=$(mktemp -d ./.update.XXXXXX)
	trap 'rm -rf "$tmp"' EXIT
	tar -xzf "$tarball" -C "$tmp"
	new=$(find "$tmp" -mindepth 1 -maxdepth 1 -type d -name 'email-blast-server-*' | head -n 1)
	[ -n "$new" ] && [ -f "$new/app/dist/server.mjs" ] && [ -f "$new/Dockerfile" ] ||
		die "not an Email Blast server release: $tarball"

	./backup.sh
	# Replace entry by entry (unlink, then rename): this running script keeps reading its old file.
	for f in "$new"/* "$new"/.[!.]*; do
		[ -e "$f" ] || continue
		name=$(basename "$f")
		rm -rf "./$name"
		mv "$f" "./$name"
	done
fi

if [ "${mode:-caddy}" = caddy ]; then
	docker compose pull caddy
fi
docker compose build --pull
# Recreate the containers so Caddy also picks up a replaced Caddyfile (behind another web server: the app only).
docker compose up -d --force-recreate --remove-orphans
docker image prune -f --filter label=org.opencontainers.image.title=email-blast-server >/dev/null

echo "Email Blast updated: $before -> $(cat VERSION 2>/dev/null || echo unknown)"
