# ---- dependencies (lockfile-pinned) ----------------------------------------
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- RDS CA bundle, for PGSSLMODE=verify-full -------------------------------
FROM alpine:3.20 AS rds-ca
RUN apk add --no-cache curl \
 && curl -fsSL -o /rds-global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem \
 && test -s /rds-global-bundle.pem

# ---- runtime ------------------------------------------------------------------
FROM node:20-alpine
ARG GIT_SHA=dev
LABEL org.opencontainers.image.title="certforge-api" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV NODE_ENV=production GIT_SHA=${GIT_SHA}
WORKDIR /app
RUN apk add --no-cache curl tini
COPY --from=rds-ca /rds-global-bundle.pem /etc/ssl/certs/rds-global-bundle.pem
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
# src/ includes the bundled content (src/content/data.json) and the SQL migrations.
COPY src ./src
USER node
EXPOSE 8080
# tini forwards SIGTERM to node, which drains in-flight requests (src/runtime.js).
# One image, two commands:
#   node src/index.js      the server (runs migrations as the app login, then listens)
#   node src/bootstrap.js  one-shot admin step that creates that login and its schema
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/index.js"]
