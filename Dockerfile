# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# The image is the Linux single binary (Node SEA) the workflows build, on distroless: no Node install,
# no pnpm, no shell. Build the binaries first: `pnpm --filter @slack-mcp/server run pack:exe:linux`.
# Bump each tag and its digest together.
ARG DISTROLESS_IMAGE=gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd
# Node links libatomic, which distroless/cc lacks; the Node image (same Debian release) carries it.
ARG NODE_IMAGE=node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5

ARG TARGETARCH


FROM ${NODE_IMAGE} AS node


# One stage per architecture: they only copy, so no emulation, and BuildKit builds just the target's.
FROM scratch AS target-amd64

COPY --chmod=755 packages/server/build/server-linux-x64 /app/server
COPY --from=node /usr/lib/x86_64-linux-gnu/libatomic.so.1* /usr/lib/x86_64-linux-gnu/


FROM scratch AS target-arm64

COPY --chmod=755 packages/server/build/server-linux-arm64 /app/server
COPY --from=node /usr/lib/aarch64-linux-gnu/libatomic.so.1* /usr/lib/aarch64-linux-gnu/


FROM target-${TARGETARCH} AS target


FROM ${DISTROLESS_IMAGE}

ENV NODE_ENV=production SLACK_MCP_CONFIG=/config/config.yaml

COPY --from=target / /

WORKDIR /app

EXPOSE 8080

ENTRYPOINT ["/app/server"]
