# Build from the repository root:  docker build -f apps/api/Dockerfile -t kofra-api .
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json .npmrc tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/web ./apps/web
RUN npm ci --workspace @kofra/api --include-workspace-root && npm cache clean --force
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["npx", "tsx", "apps/api/src/main.ts"]
