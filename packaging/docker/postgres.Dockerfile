# The database: PostgreSQL 16 with pgvector, pinned so every SentinelCore release ships a known build.
ARG BASE=pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30
FROM ${BASE}
ARG SENTINELCORE_VERSION=dev
LABEL org.opencontainers.image.title="SentinelCore database" org.opencontainers.image.version="${SENTINELCORE_VERSION}"
