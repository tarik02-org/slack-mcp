# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# The image runs the packed server: one bundled file (`vp pack`), no node_modules.
# Node matches mise.toml; bump the tag and its digest together.
ARG NODE_IMAGE=node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5


FROM ${NODE_IMAGE} AS build

ENV PNPM_HOME=/pnpm CI=true

# Corepack installs the pnpm version `packageManager` pins.
RUN corepack enable

WORKDIR /src

# Every workspace manifest, so the frozen lockfile matches; only the server and its deps install.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY packages/slack/package.json packages/slack/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/infra/package.json packages/infra/package.json
COPY packages/ci/package.json packages/ci/package.json

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@slack-mcp/server..."

COPY tsconfig.json ./
COPY packages/slack/tsconfig.json packages/slack/
COPY packages/slack/src packages/slack/src
COPY packages/server/src packages/server/src
COPY packages/server/vite.config.ts packages/server/tsconfig.json packages/server/

RUN pnpm --filter @slack-mcp/server run pack


FROM ${NODE_IMAGE}

ENV NODE_ENV=production SLACK_MCP_CONFIG=/config/config.yaml

WORKDIR /app

COPY --from=build /src/packages/server/dist/server.mjs ./server.mjs

USER node

EXPOSE 8080

CMD ["node", "server.mjs"]
