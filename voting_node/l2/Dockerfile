# NOT FOR PROFIT — civic public good, not a commercial product.
# ZK-Voting L2 operator: follows the rollup contract on L1, accepts ballots, proves and settles
# batches. Build from the voting_node directory so the shared modules can be copied.
#
# The first stage builds the prover (voting_node/prover, Rust). It takes some minutes, the first
# time and when the prover has changed. PROVER=none leaves it out: enough for a site that holds
# polls only, or votes on the first rollup.
ARG PROVER=build

FROM rust:1-bookworm AS prover-build
# "native": for the processor of this machine, which is the fastest there is. An image that is
# built on one machine and runs on another needs a name that fits both, such as x86-64-v3.
ARG PROVER_CPU=native
COPY prover/ /src/prover/
WORKDIR /src/prover
RUN set -eu; mkdir -p /out/prover; \
    RUSTFLAGS="-C target-cpu=${PROVER_CPU}" cargo build --release --locked --bin zkv_prover; \
    cp target/release/zkv_prover /out/prover/; \
    rm -rf target

FROM node:24.24.0-bookworm-slim AS prover-none
RUN mkdir -p /out/prover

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

RUN mkdir -p /opt/deps /data \
    && cd /opt/deps \
    && npm init -y >/dev/null \
    && npm install --omit=dev --no-audit --no-fund viem@2.58.15 @noble/secp256k1@3.3.0 \
    && ln -s /opt/deps/node_modules /node_modules

# The operator imports the ballot cryptography, the contract ABIs and the v2 client by relative
# path (../../apps/node/public, ../../packages); keep that layout.
# ESM `import 'viem'` ignores NODE_PATH, so /node_modules links to /opt/deps/node_modules
# (resolution walks up from /l2/rollup to /node_modules). NODE_PATH stays for require().
COPY l2/ /l2/
COPY apps/node/public/ballot-crypto.js apps/node/public/keccak.js apps/node/public/poseidon.js /apps/node/public/
COPY packages/chain-client/ /packages/chain-client/
COPY packages/ballot/ /packages/ballot/
COPY --from=prover /out/prover/ /prover/target/release/
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN printf '{"type":"module"}\n' > /apps/node/package.json \
    && chmod 755 /usr/local/bin/docker-entrypoint.sh \
    && chown -R node:node /l2 /apps /packages /data /opt/deps \
    && node --input-type=module -e "await import('/l2/rollup/operator.mjs'); await import('/l2/rollup/l1.mjs'); await import('/l2/rollup/server.mjs'); await import('/l2/rollup/boot.mjs'); await import('/l2/rollup/v2/start.mjs'); await import('/l2/rollup/v2/desk.mjs'); await import('/l2/relay/relay.mjs')"

WORKDIR /l2
# Stay root so the entrypoint can hand a fresh volume to the node user, then drop it.
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
# ./update.sh removes older images with this label.
LABEL org.opencontainers.image.title=zk-voting
EXPOSE 8546
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=8 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.L2_RPC_PORT||8546)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "rollup/main.mjs"]
