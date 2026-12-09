# syntax=docker/dockerfile:1.4
FROM docker.io/oven/bun:1.4.4-alpine AS build
WORKDIR /app
ENV TMPDIR=/tmp

RUN apk add --no-cache \
    python3 \
    make \
    g++ \
    cairo-dev \
    pango-dev \
    giflib-dev \
    librsvg-dev

COPY package.json bun.lock bunfig.toml prisma.config.ts ./
COPY apps/dashboard/package.json ./apps/dashboard/
COPY packages/ ./packages/
COPY scripts/sync-prisma.ts ./scripts/
RUN bun install --frozen-lockfile --production
RUN DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder bun run db:generate

COPY tsconfig.json ./
COPY src/ ./src/
COPY modules/ ./modules/
RUN bun run build

FROM docker.io/oven/bun:1.4.4-alpine AS runtime
WORKDIR /app

RUN apk add --no-cache \
    cairo \
    pango \
    giflib \
    librsvg \
    libjpeg-turbo \
    font-dejavu \
    font-noto-emoji \
    tini

COPY --from=build --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=build --chown=1000:1000 /app/dist ./dist
COPY --from=build --chown=1000:1000 /app/packages ./packages
COPY --from=build --chown=1000:1000 /app/modules ./modules
COPY --from=build --chown=1000:1000 /app/tsconfig.json ./tsconfig.json
COPY --from=build --chown=1000:1000 /app/package.json ./package.json
COPY --from=build --chown=1000:1000 /app/bunfig.toml ./bunfig.toml
COPY --from=build --chown=1000:1000 /app/prisma.config.ts ./prisma.config.ts
COPY --from=build --chown=1000:1000 /app/apps/dashboard/package.json ./apps/dashboard/package.json

RUN mkdir -p /app/data/addons && chown -R 1000:1000 /app/data

USER bun
EXPOSE 8091 9090

HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD ["bun", "--eval", "fetch('http://127.0.0.1:8091/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["tini", "--", "bun"]
CMD ["dist/index.js"]
