# Self-hosted Node edge for SAP: serves the iframe SPA (/embed/), mints edge sessions
# (/session/{jwt,service}), serves the External OAuth JWKS and proxies /api/* to SPCS.
# Build from the repo root:
#   docker build -f apps/sap/edge.Dockerfile -t agents-sap-edge .
# Run it hardened:
#   docker run --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp \
#     --env-file apps/sap/.env.node-edge -p 8080:8080 agents-sap-edge
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/sap/package.json packages/sap/
COPY packages/chat-core/package.json packages/chat-core/
RUN npm ci
COPY . .
RUN npm run build -w packages/sap && node packages/sap-edge/scripts/assemble-assets.mjs

FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080
# Source-only shared packages run through tsx, so their package.json (exports map) and src must both be present.
COPY package.json package-lock.json ./
COPY packages/edge-core/package.json packages/edge-core/
COPY packages/sap-edge/package.json packages/sap-edge/
RUN npm ci --omit=dev -w packages/sap-edge --include-workspace-root=false
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm
COPY --from=builder /app/packages/edge-core/src ./packages/edge-core/src
COPY --from=builder /app/packages/sap-edge/src ./packages/sap-edge/src
# The edge's default static dir (SAP_EDGE_STATIC_DIR) is packages/sap-edge/dist.
COPY --from=builder /app/packages/sap-edge/dist ./packages/sap-edge/dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node_modules/.bin/tsx", "packages/sap-edge/src/node/server.ts"]
