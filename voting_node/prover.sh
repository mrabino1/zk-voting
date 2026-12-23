#!/usr/bin/env bash
# NOT FOR PROFIT — civic public good, not a commercial product.
# For a machine of its own that makes the proofs of civic votes. Site admin > Civic votes: proofs shows the line to
# paste here. It connects to the site by itself: it needs no address and no open port. It sees
# encrypted ballots only, and cannot change a result. More: docs/self-hosting/prover.md
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"
# shellcheck source=scripts/lib/site.sh
source "$DIR/scripts/lib/site.sh"
ENV_FILE="$DIR/.env.prover.local"
NAME=zk-voting-prover

usage() {
  cat <<'TEXT'
Usage: ./prover.sh https://vote.example.org CODE   make proofs for that site, from now on
       ./prover.sh                                 once more: after an update of the site, or to start it again
       ./prover.sh --logs                          what it is doing
       ./prover.sh --stop                          stop, and forget the site

  --anyway      also on a machine with too little memory, or without a fast processor
  -h, --help    this text

The code is in Site admin > Civic votes: proofs. The machine should have 4 processors and 16 GB of memory or more.
TEXT
}

SITE="" TOKEN="" ANYWAY=""
while (( $# )); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --anyway) ANYWAY=1 ;;
    --logs) need_docker alone; exec docker logs --tail 50 -f "$NAME" ;;
    --stop)
      need_docker alone
      docker rm -f "$NAME" >/dev/null 2>&1 || true
      rm -f "$ENV_FILE"
      say "Stopped. Remove this machine in Site admin > Civic votes: proofs as well: then its code is worth nothing."
      exit 0 ;;
    http://*|https://*) SITE="${1%/}" ;;
    -*) usage >&2; fail "Unknown option: $1" ;;
    *) TOKEN="$1" ;;
  esac
  shift
done

if [[ -z "$SITE$TOKEN" ]]; then
  SITE="$(get SITE)" TOKEN="$(get TOKEN)"
  [[ -n "$SITE" ]] || { usage >&2; fail "Which site? Copy the line from its Site admin > Civic votes: proofs."; }
fi
[[ "$SITE" =~ ^https?://[A-Za-z0-9.:-]+$ && -n "$TOKEN" ]] || { usage >&2; fail "The site's address and the code are both needed."; }
[[ "$TOKEN" =~ ^[A-Za-z0-9_-]{20,}$ ]] || fail "That is not a complete code. Copy the line from Site admin > Civic votes: proofs again."

# --------------------------------------------------------------- the machine
need_docker alone
mem="$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0)"
slow=""
if [[ "$mem" =~ ^[0-9]+$ ]] && (( mem > 0 && mem < 10500000000 )); then
  slow="This machine has $(( mem / 1000000000 )) GB of memory. Making a proof takes about 10 GB, so it would fail or crawl."
elif [[ -r /proc/cpuinfo ]] && ! grep -qm1 '\bavx2\b' /proc/cpuinfo; then
  slow="This processor has no AVX2, so it would be several times slower than others."
fi
if [[ -n "$slow" && -z "$ANYWAY" ]]; then fail "$slow Take another machine, or add --anyway."; fi
[[ -z "$slow" ]] || say "$slow"

( umask 077; : > "$ENV_FILE" )
put SITE "$SITE"
put TOKEN "$TOKEN"

# The site and its machines need the same prover. The site says which state of the source it runs.
if [[ -z "${ZKV_AS_IS:-}" ]] && command -v curl >/dev/null && head="$(git rev-parse HEAD 2>/dev/null)"; then
  want="$(curl -fsS --max-time 20 "$SITE/api/version" 2>/dev/null | sed -n 's/.*"commit":"\([0-9a-f]\{7,64\}\)".*/\1/p' || true)"
  if [[ -n "$want" && "$head" != "$want"* ]]; then
    say "Getting the version that the site has."
    if { git fetch -q origin "$want" 2>/dev/null || git fetch -q origin; } && git checkout -q "$want"; then
      ZKV_AS_IS=1 exec "$DIR/prover.sh" ${ANYWAY:+--anyway}
    fi
    say "That version is not to be had from $(git remote get-url origin 2>/dev/null || echo 'where this folder is from'). Going on with the one that is here."
  fi
fi

say "Building the prover for this processor. The first time that takes 5 to 15 minutes."
docker build -f prover/Dockerfile -t "$NAME:local" . || fail "The prover could not be built. The lines above say why."
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --restart unless-stopped --network host --env-file "$ENV_FILE" \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges "$NAME:local" >/dev/null

printf 'Getting ready, which takes a minute'
for _ in $(seq 1 100); do
  log="$(docker logs "$NAME" 2>&1 || true)"
  if grep -q 'connected to' <<<"$log"; then
    say ""
    say "This machine makes proofs for $SITE now, also after a restart. You see it in Site admin > Civic votes: proofs."
    say "Stop it with: ./prover.sh --stop"
    exit 0
  fi
  if grep -qE 'does not know this machine|another version' <<<"$log"; then
    say ""
    fail "$(grep -E 'does not know this machine|another version' <<<"$log" | tail -n 1 | cut -d ' ' -f 2-)"
  fi
  printf .
  sleep 3
done
say ""
docker logs --tail 5 "$NAME" >&2 || true
fail "It has not reached the site yet. It goes on trying; look with: ./prover.sh --logs"
