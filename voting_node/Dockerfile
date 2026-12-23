# NOT FOR PROFIT — civic public good, not a commercial product.
# ZK-Voting Node: JSON API + voter / admin / back-office / explorer SPA host.
# Build from the repository root so the root .dockerignore applies.
#
# Install npm **workspaces** (`@zk-voting/chain-client` and its in-tree
# siblings). Those packages are private — they are not on the npm registry.

FROM node:24.24.0-bookworm-slim AS deps
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/node/package.json apps/node/package.json
COPY packages ./packages
RUN npm ci --omit=dev --no-audit --no-fund \
    && mkdir -p apps/node/node_modules

FROM node:24.24.0-bookworm-slim AS runner
WORKDIR /src
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data

# Coolify's dashboard HTTP probe runs inside this container as
# `curl ... || wget ...` and replaces the image HEALTHCHECK unless
# Coolify has already recorded that instruction. bookworm-slim ships
# neither binary. The HEALTHCHECK below is Node and does not need them.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl wget \
    && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /data \
    && chown node:node /data /src

COPY --from=deps --chown=node:node /src/node_modules ./node_modules
# npm ci leaves some production deps in apps/node/node_modules. Hoisting
# them onto the root copy is the wrong fix: @noble/curves@1.9.7 cannot
# replace the root @noble/curves@1.9.1 that viem and ox pin exactly, and
# the app's ^1.9.7 range does not accept 1.9.1. @simplewebauthn/server
# is installed in that same nested tree. Node resolves apps/node/src by
# walking apps/node/node_modules before /src/node_modules, so the runner
# has to contain the tree npm ci produced. An empty directory is copied
# when a future lockfile hoists everything.
COPY --from=deps --chown=node:node /src/apps/node/node_modules ./apps/node/node_modules
COPY --from=deps --chown=node:node /src/packages ./packages
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node apps/node/package.json apps/node/package.json
COPY --chown=node:node apps/node/src ./apps/node/src
COPY --chown=node:node apps/node/public ./apps/node/public
COPY --chown=node:node apps/node/scripts ./apps/node/scripts
COPY --chown=node:node apps/node/legal ./apps/node/legal
COPY --chown=node:node apps/node/site ./apps/node/site
# Repo-bundled plugins (disabled until a super admin enables them).
COPY --chown=node:node plugins ./plugins
# Self-hosting guides served at /docs (read-only Markdown).
COPY --chown=node:node docs/self-hosting ./docs/self-hosting
# The site checks its own votes with the tool that anybody can use from outside, and whoever runs
# the site finds that tool here as well (docs/AUDITOR.md).
COPY --chown=node:node tools/auditor/cli.mjs tools/auditor/export.mjs tools/auditor/rollup.mjs tools/auditor/verify.mjs tools/auditor/verifyPoll.mjs tools/auditor/vote.mjs ./tools/auditor/
COPY --chown=node:node l2/rollup/pubdata.mjs ./l2/rollup/pubdata.mjs
# The site puts elections on the v2 rollup, and its contracts on the built-in chain.
COPY --chown=node:node l2/rollup/v2/l1.mjs l2/rollup/v2/deploy.mjs l2/rollup/v2/gas.mjs ./l2/rollup/v2/
# Fails the image build when a runtime import is missing from this stage.
COPY --chown=node:node scripts/image-import-smoke.mjs ./scripts/image-import-smoke.mjs
# The writer lease (src/writerMode.mjs) and the optional L1 RPC bearer helper.
COPY --chown=node:node l2/lease ./l2/lease
COPY --chown=node:node l2/l1RpcAuth.js ./l2/l1RpcAuth.js
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh

USER node
WORKDIR /src/apps/node
# Same module lookup as `node src/server.mjs`. Non-zero exits fail the build.
RUN node /src/scripts/image-import-smoke.mjs
# Runtime starts as root only so a fresh named volume can be given to node.
# docker-entrypoint.sh drops to the node user before the server.
USER root
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
# ./update.sh removes older images with this label.
LABEL org.opencontainers.image.title=zk-voting
EXPOSE 3000
# GET /health on PORT (default 3000). HTTP 200 is success for active and standby.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=8 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# Which state of the source this is. setup.sh and update.sh say it. At the end, where it costs no rebuild.
ARG SITE_COMMIT=
ARG SITE_COMMIT_DATE=
ARG SITE_BRANCH=
ENV SITE_COMMIT=${SITE_COMMIT} SITE_COMMIT_DATE=${SITE_COMMIT_DATE} SITE_BRANCH=${SITE_BRANCH}
CMD ["node", "src/server.mjs"]
