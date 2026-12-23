#!/usr/bin/env bash
# NOT FOR PROFIT — civic public good, not a commercial product.
# Installs a voting site on this machine: asks for the site's address, makes the passwords, starts
# everything with Docker, and says which page to open. The rest is chosen there, in the browser.
# Run it again at any time, for example with another address: it changes nothing else.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"
# shellcheck source=scripts/lib/site.sh
source "$DIR/scripts/lib/site.sh"

usage() {
  cat <<'TEXT'
Usage: ./setup.sh [options]

  --domain NAME   the site's address, such as vote.example.org. "none": only on this computer,
                  to try it out
  --own-proxy     another program on this machine does HTTPS for that address already (nginx,
                  Traefik, Cloudflare Tunnel): the site then listens on this machine only
  --port NUMBER   the site's port on this machine (3000)
  --no-start      write .env, and do not start anything
  -y, --yes       ask nothing
  -h, --help      this text

What it writes is in voting_node/.env, readable for you alone. Update later with ./update.sh.
TEXT
}

DOMAIN="" OWN_PROXY="" PORT="" START=1 ASK=1
while (( $# )); do
  case "$1" in
    --domain) DOMAIN="${2:?--domain needs a name}"; shift ;;
    --domain=*) DOMAIN="${1#*=}" ;;
    --own-proxy) OWN_PROXY=1 ;;
    --port) PORT="${2:?--port needs a number}"; shift ;;
    --port=*) PORT="${1#*=}" ;;
    --no-start) START="" ;;
    -y|--yes) ASK="" ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "Unknown option: $1" ;;
  esac
  shift
done
[[ -t 0 ]] || ASK=""

# Letters and digits that nobody mixes up when reading them aloud.
random() { LC_ALL=C tr -dc 'abcdefghjkmnpqrstuvwxyz23456789' < /dev/urandom 2>/dev/null | head -c "$1" || true; }

# --------------------------------------------------------------- the machine
if [[ -n "$START" ]]; then
  need_docker
  mem="$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0)"
  if [[ "$mem" =~ ^[0-9]+$ ]] && (( mem > 0 && mem < 1800000000 )); then
    say "This machine has less than 2 GB of memory. That is too little to build the site; add swap or take a larger one."
  fi
fi

# ---------------------------------------------------------------- the address
valid() { [[ ${#1} -le 253 && "$1" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$ ]]; }
clean() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -e 's#^https\{0,1\}://##' -e 's#[/:].*$##' -e 's#\.$##' -e 's#[[:space:]]##g'; }
now="$(get VOTE_FQDN)"
if [[ -z "$DOMAIN" && -n "$ASK" ]]; then
  say "Under which address will people find your site? For example vote.example.org"
  say "The address must lead to this machine already (an A record at your domain provider)."
  say "Everybody signs in with passkeys, and those belong to the address: choose the final one."
  say ""
  if [[ -n "$now" ]]; then printf 'Address [%s]: ' "$now"; else printf 'Address [none, only try it out on this computer]: '; fi
  IFS= read -r DOMAIN || true
fi
[[ -n "$DOMAIN" ]] || DOMAIN="${now:-none}"
if [[ "$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]')" == none ]]; then DOMAIN=""; else
  DOMAIN="$(clean "$DOMAIN")"
  valid "$DOMAIN" || fail "\"$DOMAIN\" is not an address like vote.example.org."
fi

if [[ -n "$now" && "$now" != "$DOMAIN" ]]; then
  say "The site has the address $now now. Passkeys belong to an address: with another one, everybody
who has registered, you too, has to do it again."
  if [[ -n "$ASK" ]]; then
    printf 'Change it? [y/N]: '
    IFS= read -r answer || answer=""
    [[ "$answer" == [yY]* ]] || fail "Nothing was changed."
  fi
fi

# An installation that has this address already stays as it is, whatever proxy it is behind.
KEEP=""
if [[ -f "$ENV_FILE" && "$now" == "$DOMAIN" && -z "$OWN_PROXY" ]]; then KEEP=1; fi

profiles="$(get COMPOSE_PROFILES)"
without_https() { printf '%s' "$profiles" | tr ',' '\n' | sed -e 's/[[:space:]]//g' -e '/^https$/d' -e '/^local-l1$/d' -e '/^$/d' | paste -sd, -; }
has_https() { [[ ",$profiles," == *,https,* ]]; }
if [[ -n "$START" && -n "$DOMAIN" && -z "$OWN_PROXY$KEEP" ]] && ! has_https; then
  for port in 80 443; do
    if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
      fail "Port $port of this machine is in use, so the site cannot do HTTPS itself. If that is your
own web server or proxy, let it pass $DOMAIN on to http://127.0.0.1:${PORT:-3000}
and run:   ./setup.sh --domain $DOMAIN --own-proxy"
    fi
  done
  if command -v getent >/dev/null 2>&1 && ! getent hosts "$DOMAIN" >/dev/null 2>&1; then
    say "Note: $DOMAIN does not lead anywhere yet. The certificate comes by itself once it leads to this machine."
  fi
fi

# --------------------------------------------------------------- write it down
if [[ ! -f "$ENV_FILE" ]]; then
  # The database keeps the password it was started with first.
  if [[ -n "$START" ]] && docker volume inspect zk-voting_postgres-data >/dev/null 2>&1; then
    fail "There is a database of an earlier installation here (volume zk-voting_postgres-data), but not its .env with
the password. Put that .env back into $DIR. Or, if nothing in it is needed any more, remove all of it:
docker compose down --volumes"
  fi
  ( umask 077
    cat > "$ENV_FILE" <<'TEXT'
# NOT FOR PROFIT — civic public good, not a commercial product.
# Written by ./setup.sh. Secret: do not put it into git, and keep it with your backups.
# Everything else is chosen in the browser. What you add here wins over that and cannot be changed
# there; the list is in docs/self-hosting/configuration.md.
TEXT
  )
fi
chmod 600 "$ENV_FILE"
if [[ -z "$(get DATABASE_URL)" && -z "$(get POSTGRES_PASSWORD)" ]]; then put POSTGRES_PASSWORD "$(random 32)"; fi
if [[ -z "$(get SETUP_TOKEN)" ]]; then put SETUP_TOKEN "$(random 5)-$(random 5)-$(random 5)-$(random 5)"; fi
if [[ -n "$PORT" ]]; then
  [[ "$PORT" =~ ^[0-9]{2,5}$ ]] && (( PORT < 65536 )) || fail "--port needs a number."
  put ZK_VOTING_PORT "$PORT"
fi
PORT="$(get ZK_VOTING_PORT)"; PORT="${PORT:-3000}"
URL="http://localhost:$PORT"
if [[ -n "$DOMAIN" ]]; then URL="https://$DOMAIN"; fi
if [[ -z "$KEEP" ]]; then
  rest="$(without_https)"
  put VOTE_FQDN "$DOMAIN"
  # Without HTTPS browsers allow passkeys on this computer only, so nobody else needs to reach the
  # port itself either way.
  put ZK_VOTING_BIND 127.0.0.1
  if [[ -z "$DOMAIN" ]]; then
    put TRUST_PROXY ""
    put COMPOSE_PROFILES "$rest"
  else
    put TRUST_PROXY 1
    if [[ -n "$OWN_PROXY" ]]; then put COMPOSE_PROFILES "$rest"; else put COMPOSE_PROFILES "https${rest:+,$rest}"; fi
  fi
fi

LINK="$URL/setup#code=$(get SETUP_TOKEN)"
if [[ -z "$START" ]]; then
  say "Written: $ENV_FILE"
  say "Start with:   docker compose up -d --build     Then open $LINK"
  exit 0
fi

# --------------------------------------------------------------------- start
say ""
say "Building and starting. The first time takes 5 to 20 minutes, mostly for the program that proves the count."
note_version
docker compose up -d --build --remove-orphans || fail "That did not work. What went wrong stands above. Most often the machine has too little memory or disk
space (docker system df), or no connection to the internet. Run ./setup.sh again to go on."

say ""
if site_answers; then
  say ""
  say "Your site is running. Open this page to make yourself its administrator:"
  say ""
  say "    $LINK"
  say ""
  say "Keep the link to yourself: whoever opens it first gets the site. If it is set up already, just"
  say "sign in at $URL. Updates: ./update.sh"
  exit 0
fi
docker compose ps || true
docker compose logs --tail 30 node || true
fail "The site does not answer yet. Look at the lines above, or at:   docker compose logs node"
