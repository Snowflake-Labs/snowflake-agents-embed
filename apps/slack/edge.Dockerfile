# Self-hosted Slack edge (NETWORK_MODE=privatelink or no Cloudflare): serves the web chat SPA, verifies
# Slack-signed POSTs to /api/slack/*, proxies /api/* to SPCS and keeps account links in SQLite under /data.
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/slack/package.json packages/slack/
COPY packages/chat-core/package.json packages/chat-core/
RUN npm ci
COPY . .
# SPA auth mode; match the edge's SLACK_AUTH_MODE (docker build --build-arg VITE_SLACK_AUTH_MODE=...).
ARG VITE_SLACK_AUTH_MODE=snowflake-oauth
RUN VITE_SLACK_AUTH_MODE="$VITE_SLACK_AUTH_MODE" npm run build -w packages/slack

FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS runner
WORKDIR /app
ENV NODE_ENV=production \
    SLACK_DIST_ROOT=/app/dist \
    DATA_DIR=/data \
    PORT=8080
COPY package.json package-lock.json ./
COPY packages/edge-core/package.json packages/edge-core/
COPY packages/slack-edge/package.json packages/slack-edge/
RUN npm ci --omit=dev -w packages/slack-edge --include-workspace-root=false
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
COPY --from=builder /app/packages/edge-core/src ./packages/edge-core/src
COPY --from=builder /app/packages/slack-edge/src ./packages/slack-edge/src
COPY --from=builder --chown=node:node /app/packages/slack/dist ./dist
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node_modules/.bin/tsx", "packages/slack-edge/src/node/server.ts"]
