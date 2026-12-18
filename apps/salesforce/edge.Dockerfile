# Self-hosted Node edge for Salesforce: mints edge sessions (/session/jwt, /session/service) and proxies
# /api/* to SPCS. It serves no pages; the SPA ships in the org's static resource.
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/salesforce-edge/package.json packages/salesforce-edge/
COPY packages/edge-core/package.json packages/edge-core/
RUN npm ci

FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080
COPY package.json package-lock.json ./
COPY packages/edge-core/package.json packages/edge-core/
COPY packages/salesforce-edge/package.json packages/salesforce-edge/
RUN npm ci --omit=dev -w packages/salesforce-edge --include-workspace-root=false
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm
COPY --from=builder /app/packages/edge-core/src ./packages/edge-core/src
COPY --from=builder /app/packages/salesforce-edge/src ./packages/salesforce-edge/src
RUN mkdir -p /tmp/salesforce-edge-empty && chown node:node /tmp/salesforce-edge-empty
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node_modules/.bin/tsx", "packages/salesforce-edge/src/node/server.ts"]
