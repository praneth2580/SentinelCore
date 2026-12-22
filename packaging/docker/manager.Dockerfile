# The updater. scbundle cross-compiles scmanager and passes it in the build context.
FROM docker:27-cli
ARG TARGETARCH
ARG SENTINELCORE_VERSION=dev
LABEL org.opencontainers.image.title="SentinelCore updater" org.opencontainers.image.version="${SENTINELCORE_VERSION}"
COPY scmanager-linux-${TARGETARCH} /usr/local/bin/scmanager
ENTRYPOINT ["/usr/local/bin/scmanager"]
