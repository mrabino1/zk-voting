# NOT FOR PROFIT — civic public good, not a commercial product.
# What ./setup.sh, ./update.sh and ./prover.sh share. Source it with DIR set to voting_node.

ENV_FILE="$DIR/.env"

# Compose lets a variable of the shell win over the same one in .env. A DATABASE_URL or an AWS key
# that somebody has there for something else has no business in this site: only .env counts.
own_settings_only() {
  local name
  for name in $(grep -ohE '\$\{[A-Z][A-Z0-9_]*' "$DIR"/docker-compose*.yml | tr -d '${' | sort -u) COMPOSE_PROFILES; do unset "$name"; done
}
own_settings_only

say() { printf '%s\n' "$*"; }
fail() { printf '\n%s\n' "$*" >&2; exit 1; }

# One setting in .env: read it, or write it and leave every other line as it is.
get() { [[ -f "$ENV_FILE" ]] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 || true; }
put() {
  local tmp="$ENV_FILE.new"
  ( umask 077
    if [[ -f "$ENV_FILE" ]] && grep -q "^$1=" "$ENV_FILE"; then
      awk -v k="$1" -v v="$2" 'index($0, k "=") == 1 { if (!done) print k "=" v; done = 1; next } { print }' "$ENV_FILE" > "$tmp"
    else
      { if [[ -f "$ENV_FILE" ]]; then cat "$ENV_FILE"; fi; printf '%s=%s\n' "$1" "$2"; } > "$tmp"
    fi )
  mv "$tmp" "$ENV_FILE"
}

# need_docker alone: without Compose.
need_docker() {
  command -v docker >/dev/null 2>&1 || fail "Docker is not installed. On Linux:   curl -fsSL https://get.docker.com | sh
On a Mac or Windows: https://docs.docker.com/desktop/ . Then run this again."
  docker info >/dev/null 2>&1 || fail "Docker does not answer. Is it running, and may you use it? (On Linux: sudo $0)"
  [[ "${1:-}" == alone ]] || docker compose version >/dev/null 2>&1 || fail "Docker Compose is missing: https://docs.docker.com/compose/install/"
}

# Which state of the source is built here: the image remembers it, and Site admin shows it.
note_version() {
  git -C "$DIR" rev-parse HEAD >/dev/null 2>&1 || return 0
  SITE_COMMIT="$(git -C "$DIR" rev-parse HEAD)"
  SITE_COMMIT_DATE="$(git -C "$DIR" log -1 --format=%cs)"
  SITE_BRANCH="$(git -C "$DIR" rev-parse --abbrev-ref HEAD)"
  export SITE_COMMIT SITE_COMMIT_DATE SITE_BRANCH
}

# Waits up to six minutes for the site to answer. Dots, so that nobody thinks it hangs.
site_answers() {
  local _
  printf 'Waiting for the site'
  for _ in $(seq 1 120); do
    if docker compose exec -T node node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1; then
      say ""
      return 0
    fi
    printf .
    sleep 3
  done
  say ""
  return 1
}
