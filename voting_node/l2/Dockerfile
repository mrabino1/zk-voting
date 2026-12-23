# NOT FOR PROFIT — civic public good, not a commercial product.
# ZK-Voting L2 operator: follows ZkVotingRollup on L1, accepts ballots, settles batches.
# Build from the voting_node directory so the shared modules can be copied.
#
# A v2 rollup (docs/L2.md) needs the prover as well: build with PROVER=build. That takes Rust
# and some ten minutes, so it is left out otherwise.
ARG PROVER=none

FROM rust:1-bookworm AS prover-build
COPY prover/ /src/prover/
WORKDIR /src/prover
# For x86-64 one program for processors with AVX2 (all since about 2015) and one that is 1.5 times
# as fast on those with AVX-512; rollup/prover.mjs takes the right one.
RUN set -eu; mkdir -p /out/prover; \
    build() { RUSTFLAGS="-C target-cpu=$1" cargo build --release --locked --bin zkv_prover; cp target/release/zkv_prover "/out/prover/$2"; }; \
    if [ "$(uname -m)" = x86_64 ]; then build x86-64-v3 zkv_prover; build x86-64-v4 zkv_prover-avx512; else build generic zkv_prover; fi
# What voters and guardians run; the desk tool needs it (rollup/v2/desk.mjs). Built in the same
# place and with the same flags as by packages/ballot/build.mjs, so that it is the same file.
COPY prover/ /tmp/zk-voting-client/prover/
RUN cd /tmp/zk-voting-client/prover/client && CARGO_TARGET_DIR=/tmp/zk-voting-client/target \
      RUSTFLAGS="-C target-feature=+simd128 --remap-path-prefix=$CARGO_HOME=/cargo" cargo build --release --locked \
    && cp /tmp/zk-voting-client/target/wasm32-unknown-unknown/release/zk_voting_client.wasm /out/client.wasm \
    && sha256sum /out/client.wasm

FROM node:24.24.0-bookworm-slim AS prover-none
RUN mkdir -p /out/prover && touch /out/client.wasm

FROM prover-${PROVER} AS prover

FROM node:24.24.0-bookworm-slim
ENV NODE_ENV=production \
    L2_RPC_HOST=0.0.0.0 \
    L2_RPC_PORT=8546 \
    L2_DATA_DIR=/data \
    NODE_PATH=/opt/deps/node_modules

# Same probe tools as the Node image (Coolify runs `curl ... || wget ...`).
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl wget \
    && rm -rf /var/lib/apt/lists/*

# The operator imports the ballot cryptography, the contract ABIs and the v2 client by relative
# path (../../apps/node/public, ../../packages); keep that layout.
# ESM `import 'viem'` ignores NODE_PATH, so /node_modules links to /opt/deps/node_modules
# (resolution walks up from /l2/rollup to /node_modules). NODE_PATH stays for require().
COPY l2/ /l2/
COPY apps/node/public/ballot-crypto.js apps/node/public/keccak.js apps/node/public/poseidon.js /apps/node/public/
COPY packages/chain-client/ /packages/chain-client/
COPY packages/ballot/ /packages/ballot/
COPY --from=prover /out/client.wasm /packages/ballot/client.wasm
COPY --from=prover /out/prover/ /prover/target/release/
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN mkdir -p /opt/deps /data \
    && cd /opt/deps \
    && npm init -y >/dev/null \
    && npm install --omit=dev --no-audit --no-fund viem@2.58.15 \
    && ln -s /opt/deps/node_modules /node_modules \
    && printf '{"type":"module"}\n' > /apps/node/package.json \
    && chmod 755 /usr/local/bin/docker-entrypoint.sh \
    && chown -R node:node /l2 /apps /packages /data /opt/deps \
    && node --input-type=module -e "await import('/l2/rollup/operator.mjs'); await import('/l2/rollup/l1.mjs'); await import('/l2/rollup/server.mjs'); await import('/l2/rollup/boot.mjs'); await import('/l2/rollup/v2/start.mjs'); await import('/l2/rollup/v2/desk.mjs')"

WORKDIR /l2
# Stay root so the entrypoint can hand a fresh volume to the node user, then drop it.
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
EXPOSE 8546
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=8 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.L2_RPC_PORT||8546)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "rollup/main.mjs"]
