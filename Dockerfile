# syntax=docker/dockerfile:1.4
FROM docker.io/oven/bun:1.4.4-alpine AS base
WORKDIR /app
ENV TMPDIR=/tmp

RUN apk add --no-cache \
    python3 \
    make \
    g++ \
    cairo-dev \
    pango-dev \
    giflib-dev

COPY . .
RUN bun install --frozen-lockfile --production
RUN DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder bun run db:generate
RUN bun run build

# Prune build-only / frontend packages not needed at runtime or by prisma migrate
RUN rm -rf \
    /app/node_modules/typescript \
    /app/node_modules/jsdom \
    /app/node_modules/elkjs \
    /app/node_modules/react-dom \
    /app/node_modules/react \
    /app/node_modules/.bun/typescript* \
    /app/node_modules/.bun/jsdom* \
    /app/node_modules/.bun/elkjs* \
    /app/node_modules/.bun/react-dom* \
    /app/node_modules/.bun/react@* \
    && find /app/node_modules -type f \( -name "*.map" -o -name "*.d.ts" -o -name "*.d.mts" -o -name "*.d.cts" -o -name "*.md" \) -delete

FROM docker.io/oven/bun:1.4.4-alpine AS runtime
WORKDIR /app

RUN apk add --no-cache \
    cairo \
    pango \
    giflib \
    font-noto \
    curl \
    git \
    nodejs \
    tini

COPY --from=base --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=base --chown=1000:1000 /app/dist ./dist
COPY --from=base --chown=1000:1000 /app/src ./src
COPY --from=base --chown=1000:1000 /app/packages ./packages
COPY --from=base --chown=1000:1000 /app/modules ./modules
COPY --from=base --chown=1000:1000 /app/tsconfig.json ./tsconfig.json
COPY --from=base --chown=1000:1000 /app/package.json ./package.json
COPY --from=base --chown=1000:1000 /app/bunfig.toml ./bunfig.toml
COPY --from=base --chown=1000:1000 /app/prisma.config.ts ./prisma.config.ts

RUN mkdir -p /app/data/addons && chown -R 1000:1000 /app/data

USER bun
EXPOSE 8091 9090

HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD curl -f http://localhost:8091/healthz || exit 1

ENTRYPOINT ["tini", "--", "bun"]
CMD ["dist/index.js"]
