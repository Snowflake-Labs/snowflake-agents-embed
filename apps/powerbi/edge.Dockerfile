FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/cortex-server/package.json packages/cortex-server/
COPY packages/edge-core/package.json packages/edge-core/
COPY packages/powerbi-edge/package.json packages/powerbi-edge/
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev -w packages/powerbi-edge --include-workspace-root=false

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=builder /app/node_modules ./node_modules
COPY package.json ./
COPY packages/cortex-server/package.json packages/cortex-server/
COPY packages/cortex-server/src packages/cortex-server/src
COPY packages/edge-core/package.json packages/edge-core/
COPY packages/edge-core/src packages/edge-core/src
COPY packages/powerbi-edge/package.json packages/powerbi-edge/
COPY packages/powerbi-edge/src packages/powerbi-edge/src
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["node_modules/.bin/tsx", "packages/powerbi-edge/src/node/server.ts"]
