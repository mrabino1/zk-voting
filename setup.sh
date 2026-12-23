#!/usr/bin/env bash
# NOT FOR PROFIT — civic public good, not a commercial product.
# Installs a voting site on this machine. Same as voting_node/setup.sh; --help for its options.
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/voting_node/setup.sh" "$@"
