#!/bin/sh
# NOT FOR PROFIT — civic public good, not a commercial product.
# sh build.sh DIR: builds zkv_prover into DIR, for the processor PROVER_CPU (this machine's). The
# file `version` next to it says which circuits it has. The site and the machines that make proofs
# for it compare that (l2/rollup/v2/machines.mjs).
set -eu
RUSTFLAGS="-C target-cpu=${PROVER_CPU:-native}" cargo build --release --locked --bin zkv_prover
mkdir -p "$1"
cp "${CARGO_TARGET_DIR:-target}/release/zkv_prover" "$1/"
find src Cargo.toml Cargo.lock -type f | LC_ALL=C sort | xargs sha256sum | sha256sum | cut -c 1-16 > "$1/version"
