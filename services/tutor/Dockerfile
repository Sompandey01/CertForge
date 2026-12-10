# ---- dependencies (lockfile-pinned) ----------------------------------------
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- runtime ------------------------------------------------------------------
FROM node:20-alpine
ARG GIT_SHA=dev
LABEL org.opencontainers.image.title="certforge-tutor" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV NODE_ENV=production GIT_SHA=${GIT_SHA}
WORKDIR /app
RUN apk add --no-cache curl tini
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
USER node
EXPOSE 8083
# tini forwards SIGTERM to node, which drains in-flight requests (src/runtime.js).
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/index.js"]
