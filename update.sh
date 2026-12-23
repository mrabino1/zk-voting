#!/usr/bin/env bash
# NOT FOR PROFIT — civic public good, not a commercial product.
# Brings the site to the newest version. Same as voting_node/update.sh; --help for its options.
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/voting_node/update.sh" "$@"
