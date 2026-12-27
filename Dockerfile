# Self-contained all-in-one Yulor Centre image (Web workspace + Fastify/Socket.IO server).
# Builds completely inside Docker — no host Node.js or pnpm required.

# Stage 1: Export production Web workspace bundle (platform-independent static assets;
# runs natively on $BUILDPLATFORM so multi-arch builds avoid emulating Metro/Expo)
FROM --platform=$BUILDPLATFORM node:22 AS web-builder

RUN corepack enable && corepack prepare pnpm@10.11.0 --activate

WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY scripts ./scripts
COPY patches ./patches

RUN mkdir -p packages/lmc-app packages/lmc-server packages/lmc-cli packages/lmc-wire

COPY packages/lmc-app/package.json packages/lmc-app/
COPY packages/lmc-server/package.json packages/lmc-server/
COPY packages/lmc-cli/package.json packages/lmc-cli/
COPY packages/lmc-wire/package.json packages/lmc-wire/

COPY packages/lmc-app/patches packages/lmc-app/patches
COPY packages/lmc-app/sources/scripts/prepareWebVendor.mjs packages/lmc-app/sources/scripts/prepareWebVendor.mjs
COPY packages/lmc-server/prisma packages/lmc-server/prisma
COPY packages/lmc-cli/scripts packages/lmc-cli/scripts
COPY packages/lmc-cli/tools packages/lmc-cli/tools

RUN SKIP_LMC_WIRE_BUILD=1 pnpm install --frozen-lockfile --filter lmc-app... --filter lmc-wire...

COPY packages/lmc-wire ./packages/lmc-wire
COPY packages/lmc-app ./packages/lmc-app
COPY deploy/lmc/publish-web.mjs ./deploy/lmc/publish-web.mjs
COPY THIRD_PARTY_NOTICES.md ./THIRD_PARTY_NOTICES.md

# Optional LGPL-3.0 standalone dynamic HEIF/HEIC decoder plugin (default 0 = pure MIT build)
ARG LMC_ENABLE_LGPL_HEIF=0

RUN pnpm --filter lmc-wire --fail-if-no-match build
RUN LMC_ENABLE_LGPL_HEIF="${LMC_ENABLE_LGPL_HEIF}" node packages/lmc-app/sources/scripts/prepareWebVendor.mjs --strict \
    && APP_ENV=production EXPO_PUBLIC_DISABLE_ANALYTICS=1 \
    pnpm --filter lmc-app exec expo export --platform web --output-dir /tmp/web-export --clear --max-workers 2 \
    && node deploy/lmc/publish-web.mjs /tmp/web-export /srv/web \
    && rm -rf /tmp/web-export \
    && cp THIRD_PARTY_NOTICES.md /srv/web/THIRD_PARTY_NOTICES.md \
    && test -f /srv/web/index.html \
    && node -e 'const fs=require("fs"),m=JSON.parse(fs.readFileSync("packages/lmc-app/.cache/vendor-manifest.json","utf8"));for(const f of m.requiredFiles){const p="/srv/web/vendor/"+f;if(!fs.existsSync(p)){console.error("Missing vendor asset:",p);process.exit(1);}}console.log("Verified",m.requiredFiles.length,"vendor assets");'

# Stage 2: Slim server runtime with isolated production dependencies
FROM node:22-slim AS runner

# Keep the prepared pnpm in a shared, world-readable location: the server runs as the
# unprivileged `node` user, which cannot read root's home-directory corepack cache.
ENV COREPACK_HOME=/usr/local/share/corepack
RUN corepack enable && corepack prepare pnpm@10.11.0 --activate && chmod -R a+rX "$COREPACK_HOME"

WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY scripts ./scripts
COPY patches ./patches

RUN mkdir -p packages/lmc-app packages/lmc-server packages/lmc-cli packages/lmc-wire

COPY packages/lmc-app/package.json packages/lmc-app/
COPY packages/lmc-server/package.json packages/lmc-server/
COPY packages/lmc-cli/package.json packages/lmc-cli/
COPY packages/lmc-wire/package.json packages/lmc-wire/

COPY packages/lmc-app/patches packages/lmc-app/patches
COPY packages/lmc-app/sources/scripts/prepareWebVendor.mjs packages/lmc-app/sources/scripts/prepareWebVendor.mjs
COPY packages/lmc-server/prisma packages/lmc-server/prisma
COPY packages/lmc-cli/scripts packages/lmc-cli/scripts
COPY packages/lmc-cli/tools packages/lmc-cli/tools

# Install native build tools, install isolated server deps, then purge compilers in
# the same layer so pnpm hardlinks stay intact without keeping gcc/make in the image.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl ffmpeg gosu python3 make g++ \
    && SKIP_LMC_WIRE_BUILD=1 pnpm install --frozen-lockfile \
         --filter lmc-server... \
         --config.node-linker=isolated \
    && apt-get purge -y --auto-remove python3 make g++ \
    && rm -rf /var/lib/apt/lists/* /root/.local/share/pnpm/store

COPY packages/lmc-wire ./packages/lmc-wire
COPY packages/lmc-server ./packages/lmc-server

RUN pnpm --filter lmc-wire --fail-if-no-match build

COPY --from=web-builder /srv/web /srv/web
COPY deploy/lmc/docker-entrypoint.sh /usr/local/bin/yulor-entrypoint.sh
# The entrypoint starts as root only to fix ownership of an existing (possibly root-owned) data
# volume, then drops to `node` via gosu. /srv/data belongs to `node`; the code and web bundle
# only need to be readable by it (checked here without rewriting file modes into a new layer).
RUN sed -i 's/\r$//' /usr/local/bin/yulor-entrypoint.sh && chmod 0755 /usr/local/bin/yulor-entrypoint.sh \
    && mkdir -p /srv/data && chown -R node:node /srv/data \
    && gosu node sh -c 'test -r /repo/packages/lmc-server/package.json && test -r /srv/web/index.html && test -w /srv/data' \
    && gosu node pnpm --version >/dev/null

ENV NODE_ENV=production
ENV LMC_BIND_HOST=0.0.0.0
ENV LMC_WEB_DIR=/srv/web
ENV DATA_DIR=/srv/data
ENV PORT=4193

VOLUME ["/srv/data"]
EXPOSE 4193

WORKDIR /repo/packages/lmc-server
ENTRYPOINT ["/usr/local/bin/yulor-entrypoint.sh"]
CMD ["pnpm", "run", "start"]
