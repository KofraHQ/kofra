# Kofra container image. Build from the repository root:
#   docker build -f deploy/docker/Dockerfile -t kofra .
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json .npmrc tsconfig.base.json ./
COPY packages packages
COPY apps apps
COPY db db
COPY scripts scripts
RUN npm ci --no-audit --no-fund
ARG KOFRA_VERSION=0.0.0-dev
RUN KOFRA_VERSION=$KOFRA_VERSION node scripts/build.mjs

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    KOFRA_HOME=/opt/kofra \
    KOFRA_DATA_DIR=/var/lib/kofra \
    KOFRA_PORT=8080 \
    KOFRA_INSTALL_METHOD=docker
COPY --from=build /src/dist/kofra /opt/kofra
# The server needs Node.js only. Debian's security fixes are applied, and npm, npx, Corepack and Yarn, which the
# base image ships with their own dependencies, are removed: nothing runs them, and they carried most scan findings.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && useradd --system --home-dir /var/lib/kofra --shell /usr/sbin/nologin kofra \
 && mkdir -p /var/lib/kofra && chown kofra:kofra /var/lib/kofra
USER kofra
VOLUME /var/lib/kofra
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "/opt/kofra/server.mjs"]
CMD ["serve"]
