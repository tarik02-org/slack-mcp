# syntax=docker/dockerfile:1.7
# Node runs the TypeScript sources directly (type stripping), so the image is the workspace's
# production install plus `src`. Workspace packages stay outside node_modules: Node refuses to
# strip types there.
ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-slim AS deps
ENV PNPM_HOME=/pnpm CI=true
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/slack/package.json packages/slack/package.json
COPY packages/server/package.json packages/server/package.json
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --filter "@slack-mcp/server..."

FROM node:${NODE_VERSION}-slim
ENV NODE_ENV=production SLACK_MCP_CONFIG=/config/config.yaml
WORKDIR /app
COPY --from=deps /app ./
COPY packages/slack/src packages/slack/src
COPY packages/server/src packages/server/src
USER node
EXPOSE 8080
CMD ["node", "packages/server/src/main.ts"]
