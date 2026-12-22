# Build context: repository root (see docker-compose.yml).
FROM node:20-alpine AS build
WORKDIR /app
# The /api proxy target is fixed at build time.
ARG API_INTERNAL_URL=http://server:4000
ARG MEDIAMTX_INTERNAL_URL=http://mediamtx:8889
ARG NEXT_PUBLIC_MEDIAMTX_WEBRTC_URL=
ENV API_INTERNAL_URL=$API_INTERNAL_URL \
    MEDIAMTX_INTERNAL_URL=$MEDIAMTX_INTERNAL_URL \
    NEXT_PUBLIC_MEDIAMTX_WEBRTC_URL=$NEXT_PUBLIC_MEDIAMTX_WEBRTC_URL \
    NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN npm ci -w apps/web
COPY apps/web apps/web
RUN npm run build -w apps/web

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static apps/web/.next/static
COPY --from=build /app/apps/web/public apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
