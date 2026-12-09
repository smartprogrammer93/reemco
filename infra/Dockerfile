# syntax=docker/dockerfile:1
# infra/Dockerfile — REEA-1044 self-hosted production image.
#
# Built by .github/workflows/deploy-selfhosted.yml from the repo root:
#   docker build -f infra/Dockerfile --build-arg REEMCO_COMMIT=<sha> .
# and run by infra/compose.prod.yml. The image tag IS the commit sha, so a
# rollback is "redeploy the previous tag" — nothing is edited on the host.
#
# Reproducibility: base image is pinned by digest, npm ci is lockfile-exact.
# Bump the digest deliberately (record the new one in the deploy comment).
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ARG REEMCO_COMMIT
RUN test -n "$REEMCO_COMMIT" || { echo "REEMCO_COMMIT build arg is required (the deployed sha)" >&2; exit 1; }

# REEA-729 stamp parity: next.config.ts generateBuildId() reads
# VERCEL_GIT_COMMIT_SHA first, so setting it here makes the RSC build id and
# public/__commit.txt name the same artifact — the same chain the Vercel
# buildCommand uses. NEXT_OUTPUT=standalone asks Next for the traced bundle
# that `node server.js` runs (next.config.ts honours it; Vercel ignores it).
ENV VERCEL_GIT_COMMIT_SHA=$REEMCO_COMMIT \
    NEXT_OUTPUT=standalone \
    NEXT_TELEMETRY_DISABLED=1
RUN printf '%s\n' "$REEMCO_COMMIT" > public/__commit.txt \
 && node scripts/stamp-sw.mjs \
 && npm run build

# P1.1 — the ingest worker image (`reemco/ingest:<sha>`), built from the same
# commit as the app with `--target ingest`. It runs worker/index.mjs, the
# catalog queue worker for the catalog Postgres, and carries the repo's production
# dependencies so the Wave-1 ingesters can use playwright-core,
# @sparticuz/chromium, undici and zod without a second dependency tree.
# The app image stays standalone-only and never runs the worker.
#
# Declared BEFORE the runtime stage on purpose: the LAST stage of a Dockerfile
# is the default build target, and the app build runs without `--target`.
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS ingest
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1

# REEA-1863 — the browser tier needs Chromium's real system libraries, not
# just libsqlite3. Without libfontconfig and fonts, Skia aborts on the first
# font-fallback lookup with `SkFontMgr_FontConfigInterface.cpp: Not implemented`
# (SIGTRAP), so every `page.content` dies on the Cloudflare challenge page.
# libnss3/libnspr4 give NSS its root certificates; xvfb is for headed mode when
# an edge flags headless (REEMCO_HEADLESS_HEADED=1).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libsqlite3-0 libfontconfig1 fontconfig fonts-liberation fonts-dejavu-core \
      libnss3 libnspr4 xvfb \
 && rm -rf /var/lib/apt/lists/*

# The service user exists before the COPYs so --chown can resolve it by name.
RUN groupadd --system --gid 1001 reemco \
 && useradd --system --uid 1001 --gid reemco --home-dir /app --shell /usr/sbin/nologin reemco \
 && mkdir -p /data/ingest /data/images /app/.local/share \
 && chown -R reemco:reemco /data /app/.local

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY --chown=reemco:reemco worker/ ./worker/
# P1.2 — the ingester modules, the catalog migrations and the TS path loader
# run inside this image; the worker applies the schema and drains ingest_jobs.
COPY --chown=reemco:reemco src/ ./src/
COPY --chown=reemco:reemco db/ ./db/
COPY --chown=reemco:reemco scripts/ ./scripts/

USER reemco
# Same V8 cap as the app: the ingest container's 6 GiB cgroup also holds the
# headless Chromium the Cloudflare-fronted sources need, so an uncapped Node
# heap (sized from the host's memory) can leave the renderer no room and the
# browser dies mid-navigation.
CMD ["node", "--max-old-space-size=2048", "--experimental-strip-types", "worker/index.mjs"]

FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS runtime
# The runtime env deliberately does NOT set VERCEL: event-store.ts,
# metrics.ts and collect/store.ts treat VERCEL/AWS_LAMBDA as "use /tmp",
# while compose injects the durable EVENTS_DIR/METRICS_DIR/COLLECT_CACHE_DIR.
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1

# REEA-1226 — the REEA-1221 browser-clearance tier runs headless Chromium in
# this container. Chromium's NSS certificate store needs libsqlite3, which
# bookworm-slim does not ship: without it every navigation aborts with
# "FATAL: nss_util.cc ... libsqlite3.so.0: cannot open shared object file"
# (SIGTRAP) and the tier silently degrades. Installed here so the dependency
# ships with the image instead of relying on a host package.
# REEA-1863 — the same tier hits the fontconfig abort (see the ingest stage);
# the fonts and libfontconfig are installed here for the same reason.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libsqlite3-0 libfontconfig1 fontconfig fonts-liberation libnss3 libnspr4 \
 && rm -rf /var/lib/apt/lists/*

RUN groupadd --system --gid 1001 reemco \
 && useradd --system --uid 1001 --gid reemco --home-dir /app --shell /usr/sbin/nologin reemco \
 && mkdir -p /data/events /data/metrics /data/collect \
 && chown -R reemco:reemco /data

WORKDIR /app
COPY --from=build --chown=reemco:reemco /app/.next/standalone ./
COPY --from=build --chown=reemco:reemco /app/.next/static ./.next/static
COPY --from=build --chown=reemco:reemco /app/public ./public

# REEA-1226 — HOME is /app; give the service user a writable home so Chromium
# can create its persistent NSS database (/app/.local/share/pki/nssdb) instead
# of logging "Failed to create ... directory" on every launch.
RUN mkdir -p /app/.local/share && chown -R reemco:reemco /app/.local

USER reemco
EXPOSE 3000
# REEA-1250 — explicit V8 heap cap. The container's cgroup is 6 GiB and the
# browser-clearance tier holds a headless Chromium (~0.7 GiB of children) next
# to this Node process. Without a cap V8 sizes its old space from the HOST's
# memory (measured: heap_size_limit 4,144 MiB on the 32 GB box), so the Node
# process alone could ratchet past 4.7 GiB VmRSS before the kernel's OOM kill.
# 2048 MiB leaves room for Chromium, the RSC/streaming buffers and page cache
# while keeping a single fan-out inside the cgroup. /api/memory reports the
# effective limit (heapLimitBytes + heapCapOk) and the deploy gate asserts it;
# do not change this value without updating NODE_HEAP_CAP_BYTES in
# src/lib/runtime-memory.ts.
CMD ["node", "--max-old-space-size=2048", "server.js"]

