#!/bin/sh
# Email Blast web app: install or start on a Linux server with Docker. HTTPS comes from Caddy (default) or,
# when another web server such as nginx already uses ports 80 and 443, from that server.
# Safe to run again: it asks only for what .env is missing and keeps everything else, the mode included.
#   ./install.sh                        ask for missing settings, then build and start
#   ./install.sh --reconfigure          ask for the subdomain, mode and password again (also signs everyone out)
#   ./install.sh --behind-proxy [port]  no Caddy: the app listens on 127.0.0.1:<port> (default 3000) and the
#                                       web server already on ports 80 and 443 forwards to it
#   ./install.sh --caddy                Caddy serves HTTPS on ports 80 and 443 (the default mode)
set -eu
cd "$(dirname "$0")"

die() {
	printf 'Error: %s\n' "$*" >&2
	exit 1
}

# Compose files of the behind-proxy mode: written to COMPOSE_FILE in .env, which docker compose reads.
proxy_compose=docker-compose.yml:docker-compose.behind-proxy.yml

# True when $1 is a port from 1 to 65535 (digits only, no leading zero).
valid_port() {
	case $1 in
	'' | 0* | *[!0-9]*) return 1 ;;
	esac
	[ "${#1}" -le 5 ] && [ "$1" -le 65535 ]
}

reconfigure=0
mode_flag=
port_flag=
set_mode() {
	[ -z "$mode_flag" ] || [ "$mode_flag" = "$1" ] || die "use either --caddy or --behind-proxy, not both"
	mode_flag=$1
}
while [ $# -gt 0 ]; do
	case $1 in
	--reconfigure) reconfigure=1 ;;
	--caddy) set_mode caddy ;;
	--behind-proxy)
		set_mode external
		case ${2:-} in
		'' | -*) ;;
		*)
			valid_port "$2" || die "the port after --behind-proxy must be a number from 1 to 65535, not '$2'"
			port_flag=$2
			shift
			;;
		esac
		;;
	*) die "unknown option '$1' (options: --reconfigure, --behind-proxy [port], --caddy)" ;;
	esac
	shift
done

[ -f Dockerfile ] && [ -d app ] || die "run this from the extracted release folder (Dockerfile or app/ is missing)"
command -v docker >/dev/null 2>&1 || die "Docker is not installed: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is missing ('docker compose' must work)"
docker info >/dev/null 2>&1 || die "cannot reach the Docker daemon: start Docker, or run this script with sudo"
command -v openssl >/dev/null 2>&1 || die "openssl is missing (it generates SESSION_SECRET)"

# Value of KEY in .env without surrounding quotes; empty when unset.
env_get() {
	[ -f .env ] || return 0
	sed -n "s/^$1=//p" .env | tail -n 1 | sed "s/^'\(.*\)'\$/\1/; s/^\"\(.*\)\"\$/\1/"
}

domain=$(env_get DOMAIN)
password=$(env_get ACCESS_PASSWORD)
secret=$(env_get SESSION_SECRET)
secure=$(env_get SECURE_COOKIES)
worker_url=$(env_get WORKER_URL)
worker_token=$(env_get WORKER_TOKEN)
mode=$(env_get PROXY_MODE)
app_port=$(env_get APP_PORT)
compose_file=$(env_get COMPOSE_FILE)
stored_mode=${mode:-caddy}
stored_port=$app_port
if [ "$reconfigure" = 1 ]; then
	domain=
	password=
	secret=
fi

# The mode is asked together with the subdomain (first install, --reconfigure) unless an option sets it.
ask_mode=0
if [ -z "$domain" ] && [ -z "$mode_flag" ]; then ask_mode=1; fi
if [ -n "$mode_flag" ]; then mode=$mode_flag; fi
if [ -n "$port_flag" ]; then app_port=$port_flag; fi
case $mode in
'' | caddy | external) ;;
*) die "PROXY_MODE in .env is '$mode': run ./install.sh --caddy or ./install.sh --behind-proxy" ;;
esac

changed=0
if [ -z "$domain" ] || [ -z "$password" ]; then
	[ -t 0 ] || die "settings are missing and there is no terminal to ask on"
	changed=1
fi

while [ -z "$domain" ]; do
	printf 'Subdomain for the web app (for example mail.example.com): '
	IFS= read -r answer || die "no input"
	answer=$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]' | sed 's#^https\{0,1\}://##; s#/.*$##; s/[[:space:]]//g')
	if printf '%s\n' "$answer" | grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$'; then
		domain=$answer
	else
		echo "Not a host name. Enter only the name, like mail.example.com."
	fi
done

if [ "$ask_mode" = 1 ]; then
	default=1
	[ "${mode:-caddy}" = caddy ] || default=2
	cat <<EOF

Who serves HTTPS for $domain on this server?
  1) Caddy, installed with the app: it uses ports 80 and 443 and gets the certificate itself.
  2) Another web server such as nginx already uses ports 80 and 443: it forwards to the app.
EOF
	while :; do
		printf 'Choose 1 or 2 [%s]: ' "$default"
		IFS= read -r answer || die "no input"
		answer=$(printf '%s' "$answer" | tr -d '[:space:]')
		case ${answer:-$default} in
		1)
			mode=caddy
			break
			;;
		2)
			mode=external
			break
			;;
		*) echo "Enter 1 or 2." ;;
		esac
	done
	while [ "$mode" = external ]; do
		printf 'Port on 127.0.0.1 for that web server to forward to [%s]: ' "${app_port:-3000}"
		IFS= read -r answer || die "no input"
		answer=$(printf '%s' "$answer" | tr -d '[:space:]')
		if valid_port "${answer:-${app_port:-3000}}"; then
			app_port=${answer:-${app_port:-3000}}
			break
		fi
		echo "Enter a number from 1 to 65535."
	done
fi

mode=${mode:-caddy}
want_compose=
if [ "$mode" = external ]; then
	app_port=${app_port:-3000}
	valid_port "$app_port" || die "APP_PORT in .env is '$app_port': run ./install.sh --behind-proxy <port from 1 to 65535>"
	want_compose=$proxy_compose
fi
if [ "$mode" != "$stored_mode" ] || [ "$compose_file" != "$want_compose" ]; then changed=1; fi
if [ "$mode" = external ] && [ "$app_port" != "$stored_port" ]; then changed=1; fi

# Reads a line without showing it on screen; the result is in $entered.
read_hidden() {
	stty -echo
	printf '%s' "$1"
	IFS= read -r entered || entered=
	stty echo
	printf '\n'
}
if [ -t 0 ]; then
	trap 'stty echo 2>/dev/null || true' EXIT
	trap 'exit 130' INT TERM
fi

while [ -z "$password" ]; do
	read_hidden 'Sign-in password (12+ characters, not shown): '
	first=$entered
	read_hidden 'Same password again: '
	if [ "$first" != "$entered" ]; then
		echo "The two entries differ. Try again."
	elif [ "${#first}" -lt 12 ]; then
		echo "Too short. Use at least 12 characters."
	else
		case $first in
		*"'"*) echo "Choose a password without the ' character." ;;
		*) password=$first ;;
		esac
	fi
done
first=
entered=

if [ -z "$secret" ]; then
	secret=$(openssl rand -hex 32)
	changed=1
fi

if [ "$changed" = 1 ]; then
	umask 077
	tmp=.env.tmp.$$
	{
		echo "# Email Blast web app settings, written by install.sh. Private: keep mode 600."
		printf "DOMAIN='%s'\n" "$domain"
		printf "ACCESS_PASSWORD='%s'\n" "$password"
		printf "SESSION_SECRET='%s'\n" "$secret"
		printf "SECURE_COOKIES='%s'\n" "${secure:-1}"
		if [ -n "$worker_url" ]; then printf "WORKER_URL='%s'\n" "$worker_url"; fi
		if [ -n "$worker_token" ]; then printf "WORKER_TOKEN='%s'\n" "$worker_token"; fi
		echo "# Who serves HTTPS (caddy or external). Switch with ./install.sh --caddy or --behind-proxy [port]."
		printf "PROXY_MODE='%s'\n" "$mode"
		if [ "$mode" = external ]; then
			printf "APP_PORT='%s'\n" "$app_port"
			echo "# Read by docker compose: no Caddy, and the app published on 127.0.0.1:APP_PORT."
			printf "COMPOSE_FILE='%s'\n" "$proxy_compose"
		fi
	} >"$tmp"
	chmod 600 "$tmp"
	mv "$tmp" .env
	echo "Saved settings to $(pwd)/.env (mode 600)."
fi
password=

# Switching from Caddy: its container would keep ports 80 and 443 from the other web server.
if [ "$mode" = external ] && [ -n "$(docker compose --profile caddy ps -aq caddy)" ]; then
	echo "Removing the Caddy container (its certificates stay in the caddy_data volume)."
	docker compose --profile caddy rm -sf caddy
fi

echo "Building and starting Email Blast $(cat VERSION 2>/dev/null || true). The first run downloads images and takes a few minutes."
if [ "$mode" = caddy ]; then
	docker compose up -d --build --remove-orphans
	cat <<EOF

Email Blast is running: https://$domain
Sign in with the password you set.

Next steps
  1. DNS: an A record for $domain pointing at this server's public IP address, proxy status "DNS only".
  2. Firewall: allow incoming TCP 80, TCP 443 and UDP 443.
  3. Open https://$domain. Caddy gets the certificate once DNS points here; to watch it:
       docker compose logs -f caddy

Later
  Back up the data:  ./backup.sh
  Update:            ./update.sh /path/to/email-blast-server-<version>.tar.gz
  Change subdomain or password:  ./install.sh --reconfigure
  Another web server takes ports 80 and 443:  ./install.sh --behind-proxy [port]
EOF
else
	docker compose up -d --build --remove-orphans ||
		die "starting failed. If port $app_port on 127.0.0.1 is taken, pick another: ./install.sh --behind-proxy <port>"
	cat <<EOF

Email Blast is running on http://127.0.0.1:$app_port (reachable from this server only).
Sign in at https://$domain once your web server forwards it, with the password you set.

Next steps
  1. Web server: serve https://$domain with your certificate and forward it to http://127.0.0.1:$app_port.
     Pass the Host header, set X-Forwarded-For (nginx: \$proxy_add_x_forwarded_for) and allow
     request bodies up to 20 MB (attachments). An nginx example is in docs/install/linux-server.md,
     section "Behind nginx or another web server".
  2. DNS: an A record for $domain pointing at this server's public IP address, proxy status "DNS only".
  3. Open https://$domain.

Later
  Back up the data:  ./backup.sh
  Update:            ./update.sh /path/to/email-blast-server-<version>.tar.gz
  Change subdomain or password:  ./install.sh --reconfigure
  Let Caddy serve HTTPS instead:  ./install.sh --caddy
EOF
fi
