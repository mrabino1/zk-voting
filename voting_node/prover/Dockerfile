# NOT FOR PROFIT — civic public good, not a commercial product.
# A machine that makes proofs for a voting site (docs/self-hosting/prover.md). ../prover.sh builds
# this, with voting_node as the context, and starts it. The first part is the same as in
# ../l2/Dockerfile.
FROM rust:1-bookworm AS prover-build
ARG PROVER_CPU=native
WORKDIR /src/prover
COPY prover/Cargo.toml prover/Cargo.lock prover/rust-toolchain.toml prover/build.sh ./
COPY prover/src/ src/
RUN PROVER_CPU="${PROVER_CPU}" sh build.sh /out/prover && rm -rf target

FROM node:24.24.0-bookworm-slim
ENV NODE_ENV=production
COPY --from=prover-build /out/prover/ /prover/
COPY prover/box/box.mjs /prover/box.mjs
USER node
CMD ["node", "/prover/box.mjs"]
