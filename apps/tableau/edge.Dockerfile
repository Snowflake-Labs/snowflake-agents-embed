# Self-hosted edge for Tableau Server / NETWORK_MODE=privatelink: serves the
# extension SPA and proxies /api/* and /oauth/* to privatelink_ingress_url.
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/tableau/package.json packages/tableau/
COPY packages/chat-core/package.json packages/chat-core/
RUN npm ci
COPY . .
# SPA auth mode; match the edge's TABLEAU_AUTH_MODE (docker build --build-arg VITE_TABLEAU_AUTH_MODE=...).
ARG VITE_TABLEAU_AUTH_MODE=pat
RUN VITE_TABLEAU_AUTH_MODE="$VITE_TABLEAU_AUTH_MODE" npm run build -w packages/tableau

FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS runner
WORKDIR /app
ENV NODE_ENV=production \
    TAB_DIST_ROOT=/app/dist \
    PORT=8080
COPY package.json package-lock.json ./
COPY packages/edge-core/package.json packages/edge-core/
COPY packages/tableau-edge/package.json packages/tableau-edge/
RUN npm ci --omit=dev -w packages/tableau-edge --include-workspace-root=false
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm
COPY --from=builder /app/packages/edge-core/src ./packages/edge-core/src
COPY --from=builder /app/packages/tableau-edge/src ./packages/tableau-edge/src
COPY --from=builder --chown=node:node /app/packages/tableau/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node_modules/.bin/tsx", "packages/tableau-edge/src/node/server.ts"]
