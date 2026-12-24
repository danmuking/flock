# Stage 1: Build standalone React Web UI
FROM node:22-bookworm-slim AS web-builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY apps/desktop/package.json ./apps/desktop/
RUN pnpm install --filter @flock/desktop
COPY apps/desktop ./apps/desktop
RUN pnpm --filter @flock/desktop build:web

# Stage 2: Build Rust Core Daemon (release binary)
FROM rust:1.85-bookworm AS rust-builder
WORKDIR /app
COPY crates/flock-daemon ./crates/flock-daemon
RUN cargo build --release --manifest-path crates/flock-daemon/Cargo.toml

# Stage 3: Minimal Server Runtime
FROM ubuntu:24.04 AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    bash \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=rust-builder /app/crates/flock-daemon/target/release/flock-daemon /usr/local/bin/flock-daemon
COPY --from=web-builder /app/apps/desktop/dist-web /app/web

RUN mkdir -p /data /workspaces

ENV FLOCK_HOST=0.0.0.0
ENV FLOCK_PORT=17420
ENV FLOCK_WEB_DIR=/app/web
ENV FLOCK_DB_PATH=/data/flock.db
ENV FLOCK_MAX_CONCURRENCY=4

EXPOSE 17420

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${FLOCK_PORT}/api/health || exit 1

ENTRYPOINT ["flock-daemon", "serve"]
