# jira-server for SPCS: the /api/* chat backend behind the Jira edge and the comment bot (Forge trigger
# deliveries forwarded by the edge). No build step: tsx runs the TypeScript sources.
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/jira-server/package.json packages/jira-server/
COPY packages/chat-core/package.json packages/chat-core/
COPY packages/cortex-server/package.json packages/cortex-server/
RUN npm ci
COPY . .

FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402 AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY packages/jira-server/package.json packages/jira-server/
COPY packages/chat-core/package.json packages/chat-core/
COPY packages/cortex-server/package.json packages/cortex-server/
RUN npm ci --omit=dev -w packages/jira-server --include-workspace-root=false
COPY --from=builder /app/packages/jira-server/src ./packages/jira-server/src
COPY --from=builder /app/packages/chat-core/src ./packages/chat-core/src
COPY --from=builder /app/packages/cortex-server/src ./packages/cortex-server/src
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm
# Alpine ships no fonts; without them resvg drops every label from the chart PNGs the bot posts.
RUN apk add --no-cache font-dejavu
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/healthz || exit 1
CMD ["node_modules/.bin/tsx", "packages/jira-server/src/index.ts"]
