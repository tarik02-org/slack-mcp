# syntax=docker/dockerfile:1.7
# The image runs the packed server: one bundled file (`vp pack`), no node_modules.
ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-slim AS build
ENV PNPM_HOME=/pnpm CI=true
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY packages/slack/package.json packages/slack/package.json
COPY packages/server/package.json packages/server/package.json
# Every workspace manifest, so the frozen lockfile matches; only the server and its deps install.
COPY packages/infra/package.json packages/infra/package.json
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@slack-mcp/server..."
COPY tsconfig.json ./
COPY packages/slack/tsconfig.json packages/slack/
COPY packages/slack/src packages/slack/src
COPY packages/server/src packages/server/src
COPY packages/server/vite.config.ts packages/server/tsconfig.json packages/server/
RUN pnpm --filter @slack-mcp/server run pack

FROM node:${NODE_VERSION}-slim
ENV NODE_ENV=production SLACK_MCP_CONFIG=/config/config.yaml
WORKDIR /app
COPY --from=build /src/packages/server/dist/server.mjs ./server.mjs
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
