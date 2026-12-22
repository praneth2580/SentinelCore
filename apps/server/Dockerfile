# Build context: repository root (see docker-compose.yml).
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
RUN npm ci -w apps/server
COPY apps/server apps/server
RUN npm run build -w apps/server

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
RUN npm ci -w apps/server --omit=dev
COPY --from=build /app/apps/server/dist apps/server/dist
COPY apps/server/migrations apps/server/migrations
# Event pictures (a volume in docker-compose.yml); owned by node so the server can write them.
RUN mkdir -p /app/data/snapshots && chown -R node:node /app/data
# Set by the release bundler; reported by /health so the updater can tell a new version started.
# Last, so a new version number doesn't rebuild the layers above.
ARG SENTINELCORE_VERSION=dev
ENV SENTINELCORE_VERSION=$SENTINELCORE_VERSION
USER node
EXPOSE 4000
CMD ["node", "apps/server/dist/index.js"]
