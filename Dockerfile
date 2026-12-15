# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# The image is the bundle the workflows build (`vp pack`: one `server.mjs`) and the official Node
# binary, on distroless: no pnpm, no shell. Not the SEA binary: its injected ELF layout is refused by
# some kernels' loaders (Oracle UEK 6.12 on aarch64: "exec format error").
# Build the bundle first: `pnpm --filter @slack-mcp/server run pack`. Bump each tag and its digest together.
ARG DISTROLESS_IMAGE=gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd
# Node from here (it matches mise.toml); it links libatomic, which distroless/cc lacks.
ARG NODE_IMAGE=node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5

ARG TARGETARCH


FROM ${NODE_IMAGE} AS node


# One stage per architecture for the library path: they only copy, so no emulation.
FROM scratch AS libs-amd64

COPY --from=node /usr/lib/x86_64-linux-gnu/libatomic.so.1* /usr/lib/x86_64-linux-gnu/


FROM scratch AS libs-arm64

COPY --from=node /usr/lib/aarch64-linux-gnu/libatomic.so.1* /usr/lib/aarch64-linux-gnu/


FROM libs-${TARGETARCH} AS libs


FROM ${DISTROLESS_IMAGE}

ENV NODE_ENV=production SLACK_MCP_CONFIG=/config/config.yaml

COPY --from=libs / /
COPY --from=node /usr/local/bin/node /app/node
COPY packages/server/dist/server.mjs /app/server.mjs

WORKDIR /app

EXPOSE 8080

ENTRYPOINT ["/app/node", "/app/server.mjs"]
