FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS builder
WORKDIR /app
# Every workspace manifest is copied so `npm ci` passes the lockfile integrity check.
COPY package.json package-lock.json ./
COPY packages/powerbi-server/package.json packages/powerbi-server/
COPY packages/powerbi/package.json packages/powerbi/
COPY packages/powerbi-edge/package.json packages/powerbi-edge/
COPY packages/chat-core/package.json packages/chat-core/
COPY packages/cortex-server/package.json packages/cortex-server/
COPY packages/edge-core/package.json packages/edge-core/
COPY packages/server/package.json packages/server/
COPY packages/tab/package.json packages/tab/
COPY packages/teams-edge/package.json packages/teams-edge/
RUN npm ci
COPY . .
RUN npm run build -w packages/powerbi-server

FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY packages/powerbi-server/package.json packages/powerbi-server/
COPY packages/powerbi/package.json packages/powerbi/
COPY packages/chat-core/package.json packages/chat-core/
COPY packages/cortex-server/package.json packages/cortex-server/
RUN npm ci --omit=dev -w packages/powerbi-server --include-workspace-root=false
COPY --from=builder --chown=node:node /app/packages/powerbi-server/dist ./packages/powerbi-server/dist
COPY --from=builder /app/packages/chat-core/src ./packages/chat-core/src
COPY --from=builder /app/packages/cortex-server/src ./packages/cortex-server/src
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/healthz || exit 1
CMD ["node_modules/.bin/tsx", "packages/powerbi-server/dist/index.js"]
