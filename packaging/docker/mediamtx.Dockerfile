# Build context: repository root. MediaMTX 1.22.1 with SentinelCore's configuration built in.
ARG BASE=bluenviron/mediamtx@sha256:6f34ff2cb70de9822abf090b51e9a99cebf90f763b764e2364931df9cc27219a
FROM ${BASE}
ARG SENTINELCORE_VERSION=dev
LABEL org.opencontainers.image.title="SentinelCore video server" org.opencontainers.image.version="${SENTINELCORE_VERSION}"
COPY infra/mediamtx/mediamtx.yml /mediamtx.yml
