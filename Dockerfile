# syntax=docker/dockerfile:1.7
# One build, two images:
#   docker build --target api -t authentrace-api .
#   docker build --target web -t authentrace-web .

ARG NODE_VERSION=22

# ------------------------------------------------------------------ build
FROM node:${NODE_VERSION}-alpine AS build
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN npm install --global pnpm@10.34.9
WORKDIR /repo

# Dependencies first, so source changes reuse the cached install layer.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile

COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/api apps/api
COPY apps/web apps/web

# Build-time settings of the web app (see .env.example).
ARG VITE_API_URL=
ARG VITE_DEMO_ACCOUNTS=false
RUN pnpm --filter @authentrace/core build \
 && pnpm --filter @authentrace/api build \
 && pnpm --filter @authentrace/web build \
 && pnpm --filter @authentrace/api deploy --prod --legacy /out/api

# ------------------------------------------------------------------ api
FROM node:${NODE_VERSION}-alpine AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/api ./
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=6 \
  CMD wget -qO- http://127.0.0.1:4000/healthz || exit 1
CMD ["node", "dist/index.js"]

# ------------------------------------------------------------------ web
FROM nginxinc/nginx-unprivileged:stable-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY docker/api-proxy.conf /etc/nginx/snippets/api-proxy.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
