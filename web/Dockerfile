# ---- the one third-party script ----------------------------------------------
# Three.js r128 comes from npm (== 0.128.0) with its integrity hash pinned in
# vendor-deps/package-lock.json, instead of an unverified curl from a CDN.
FROM node:20-alpine AS vendor
WORKDIR /vendor
COPY vendor-deps/package.json vendor-deps/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund \
 && cp node_modules/three/build/three.min.js /vendor/three.min.js \
 && test -s /vendor/three.min.js

# ---- serve -------------------------------------------------------------------
# nginx-unprivileged runs as uid 101 and needs no root at any point.
FROM nginxinc/nginx-unprivileged:1.27-alpine
ARG GIT_SHA=dev
LABEL org.opencontainers.image.title="certforge-web" org.opencontainers.image.revision="${GIT_SHA}"
ENV API_HOST=api API_PORT=8080
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --chmod=755 05-dns-resolver.envsh /docker-entrypoint.d/05-dns-resolver.envsh
COPY index.html /usr/share/nginx/html/index.html
COPY css /usr/share/nginx/html/css
COPY js  /usr/share/nginx/html/js
COPY --from=vendor /vendor/three.min.js /usr/share/nginx/html/vendor/three.min.js
EXPOSE 8000
