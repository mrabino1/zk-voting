#!/usr/bin/env bash
# NOT FOR PROFIT — civic public good, not a commercial product.
# Brings this site to the newest version of its source code: gets it, builds it while the site goes
# on, makes a backup, and then changes over. Settings, texts, looks and votes stay as they are.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"
# shellcheck source=scripts/lib/site.sh
source "$DIR/scripts/lib/site.sh"

usage() {
  cat <<'TEXT'
Usage: ./update.sh [options]

  --back          go back to the version before the last update, with today's data
  --no-pull       use the source code as it is here
  --no-backup     without a backup (it goes to voting_node/backups; the last 5 stay)
  --now           also while a civic vote is at its end
  -h, --help      this text

A backup holds the site's keys and everything that people have entered: keep it safe, and somewhere
else as well. How to use one: docs/self-hosting/backups.md
TEXT
}

# Ethereum takes the ballots of a civic vote for a quarter of an hour after its end and never again. So
# nothing is changed from ten minutes before the end of one until twenty minutes after it.
wait_for_last_ballots() {
  [[ -z "$NOW" && -n "$(docker compose ps -q node 2>/dev/null)" ]] || return 0
  local when
  when="$(docker compose exec -T node node -e '
    fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/elections`).then((r) => r.json()).then(({ elections = [] }) => {
      const left = (e) => Math.round((Number(e.cutoffTime) * 1000 - Date.now()) / 60000);
      const e = elections.find((x) => x.rollupElectionId && !x.cancelled && left(x) <= 10 && left(x) > -20);
      if (e) console.log(left(e) > 0 ? `ends in ${left(e)} minutes` : `has ended ${-left(e)} minutes ago`);
    }).catch(() => {});' 2>/dev/null || true)"
  [[ -z "$when" ]] || fail "A civic vote $when. Its last ballots have to be on Ethereum within a quarter of an hour after the end,
or they are lost, so this is no time to change anything. The site goes on as before. Try again in half
an hour. If you have to do it now all the same:   ./update.sh --now"
}

# All in a function: getting a new version may replace this file while it runs.
main() {
BACK="" PULL=1 BACKUP=1 NOW="" args=()
for arg in "$@"; do
  case "$arg" in
    --back) BACK=1 ;;
    --no-pull) PULL="" ;;
    --no-backup) BACKUP=""; args+=("$arg") ;;
    --now) NOW=1; args+=("$arg") ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "Unknown option: $arg" ;;
  esac
done

[[ -f "$ENV_FILE" ]] || fail "There is no installation here yet: run ./setup.sh"
need_docker
IMAGES="zk-voting-node zk-voting-l2"

if [[ -n "$BACK" ]]; then
  for image in $IMAGES; do docker image inspect "$image:previous" >/dev/null 2>&1 || fail "There is no earlier version of $image on this machine."; done
  put ZK_VOTING_IMAGE_TAG previous
  docker compose up -d --no-build
  site_answers || fail "The earlier version does not answer either:   docker compose logs node"
  say "The site runs in the version before the last update. The next ./update.sh takes the newest again."
  exit 0
fi

wait_for_last_ballots

# ------------------------------------------------------------------ the source
before="$(git rev-parse --short HEAD 2>/dev/null || true)"
if [[ -n "$PULL" && -n "$before" ]]; then
  say "Getting the newest version..."
  git pull --ff-only || fail "The source code here cannot be brought up to date by itself, most often because files were changed in this
folder. See them with:   git status
What you want to look different belongs in Site admin or in a plugin, not in these files
(docs/self-hosting/customizing.md). To update without getting anything new:   ./update.sh --no-pull"
fi
after="$(git rev-parse --short HEAD 2>/dev/null || true)"
# The new version may update in another way.
if [[ -n "$PULL" && "$before" != "$after" ]]; then
  exec "$DIR/update.sh" --no-pull ${args[@]+"${args[@]}"}
fi

# ------------------------------------------------------------------- build
# The one that runs now stays at hand for --back.
tag="$(get ZK_VOTING_IMAGE_TAG)"
if [[ "${tag:-local}" == local ]]; then
  for image in $IMAGES; do
    if docker image inspect "$image:local" >/dev/null 2>&1; then docker tag "$image:local" "$image:previous"; fi
  done
fi
if [[ "$tag" == previous ]]; then put ZK_VOTING_IMAGE_TAG ""; fi
say "Building. The site goes on in the meantime."
note_version
docker compose build || fail "The new version could not be built. The site goes on as before."

# ------------------------------------------------------------------ backup
if [[ -n "$BACKUP" ]]; then
  to="backups/update-$(date +%Y%m%d-%H%M%S)"
  ( umask 077; mkdir -p "$to" )
  say "Backup into voting_node/$to"
  copy() { # service, folder in it, file here, optional
    if [[ -n "$(docker compose ps -q "$1" 2>/dev/null)" ]]; then
      ( umask 077; docker compose exec -T "$1" tar -czf - -C "$2" . > "$to/$3" ) || [[ -n "${4:-}" ]] ||
        fail "The backup did not work. Nothing has changed yet. Without one:   ./update.sh --no-backup"
    fi
  }
  if [[ -z "$(get DATABASE_URL)" || "$(get DATABASE_URL)" == *@db:* ]]; then
    ( umask 077; docker compose exec -T db sh -c 'pg_dump --clean --if-exists -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$to/database.sql.gz" ) ||
      fail "The backup of the database did not work. Nothing has changed yet. Without one:   ./update.sh --no-backup"
  else
    say "Your database is not part of this installation: back it up where it is."
  fi
  copy node /data site.tar.gz
  if docker compose exec -T node test -d /install 2>/dev/null; then copy node /install keys.tar.gz; fi
  copy l2 /data l2.tar.gz
  copy l1 /data practice-chain.tar.gz optional
  # Where the first contract is, for votes from before December 2026.
  if docker compose exec -T node sh -c 'ls /deployments/*.json' > /dev/null 2>&1; then copy node /deployments first-contract.tar.gz optional; fi
  cp -p "$ENV_FILE" "$to/env"
  # Only those that this script has made.
  ls -1d backups/update-[0-9]* 2>/dev/null | sort -r | tail -n +6 | while IFS= read -r old; do rm -rf -- "${DIR:?}/$old"; done
fi

# -------------------------------------------------------------- change over
wait_for_last_ballots
docker compose up -d --remove-orphans
if ! site_answers; then
  docker compose logs --tail 30 node || true
  fail "The new version does not answer. Go back to the one before with:   ./update.sh --back"
fi
docker image prune -f --filter label=org.opencontainers.image.title=zk-voting >/dev/null 2>&1 || true
say "The site is up to date${after:+ ($after)}."
}

main "$@"
exit
