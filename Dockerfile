# syntax=docker/dockerfile:1
#
# AiKei-Discord — hardened production image.
# Multi-stage: toolchain (build) tidak ikut ke image runtime.
# Jalankan sebagai user non-root, tanpa compilers, tanpa Python/Chromium secara default.
#
# Build:
#   docker build -t aikei-discord:hardened .
# Opsional — sertakan interpreter Python untuk tool run_code (tidak disarankan untuk
# deployment multi-user/tidak tepercaya; eksekusi kode tetap dibatasi Admin/Owner):
#   docker build --build-arg WITH_PYTHON=true -t aikei-discord:hardened .

############################
# Builder: kompilasi native module (@discordjs/opus, davey, dll.)
############################
FROM node:22-bookworm-slim AS builder
WORKDIR /app

# Jangan unduh Chromium Playwright saat npm ci (browser tidak dipakai di image ini).
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    npm_config_audit=false \
    npm_config_fund=false

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates python3 make g++ build-essential \
      libopus-dev libsodium-dev \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

############################
# Runtime: minimal, tanpa toolchain
############################
FROM node:22-bookworm-slim AS runtime

# Opsional: python3 untuk run_code (spawn python3). Default: tidak disertakan,
# sehingga jalur eksekusi kode OS-level Python tidak ada di dalam image.
ARG WITH_PYTHON=false

# Samakan path dengan konvensi proyek (.env.example, config default, mcp_servers.json,
# dan start.sh memakai /home/container). Ini mencegah env-file menimpa TMP_DIR dll ke
# path yang tidak ada/tidak dapat ditulis di dalam container.
ENV HOME=/home/container \
    NODE_ENV=production \
    TZ=UTC \
    TMP_DIR=/home/container/tmp \
    WORKSPACE_DIR=/home/container/workspace \
    SANDBOX_DIR=/home/container/sandbox \
    PLAYWRIGHT_BROWSERS_PATH=/home/container/.cache/ms-playwright \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PLAYWRIGHT_ENABLED=false

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates tini libopus0 libsodium23 \
 && if [ "$WITH_PYTHON" = "true" ]; then \
      apt-get install -y --no-install-recommends python3; \
    fi \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /home/container/tmp /home/container/workspace \
             /home/container/sandbox /home/container/.cache/ms-playwright \
 && chown -R node:node /home/container

WORKDIR /home/container

# node_modules hasil build (native addons siap jalan); sumber disalin terpisah.
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json package-lock.json config.json mcp_servers.json ./
COPY --chown=node:node src ./src

# Proses bot sebagai user non-root (uid/gid 1000 = user `node`).
USER node

# Init untuk reaping zombie + propagasi sinyal SIGTERM yang bersih.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/index.js"]

# Bot hanya membuat koneksi KELUAR (Discord gateway + voice UDP, API, MySQL/MCP).
# Tidak ada port inbound yang perlu di-EXPOSE.
