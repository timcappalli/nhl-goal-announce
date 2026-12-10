# Same hardened image family for build and runtime (the -dev variant adds npm and a shell)
# Pinned by multi-platform index digest; update with: docker buildx imagetools inspect dhi.io/node:26[-dev]
FROM dhi.io/node:26-dev@sha256:16766375b9d473df999760ff730a4fa327152bf2daf9bb874fc9b6eaa2a1fe66 AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM dhi.io/node:26@sha256:c20350296f22c621dfe9dea5fc50d149721b6261c20a1862e069caf076ab2b47
# Kept in sync with package.json by `mise run bump`; checked by test/version.test.js
ARG VERSION=2026.04.20
LABEL org.opencontainers.image.version=$VERSION
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json app.js nhl.js utils.js ./

# Hardened runtime has no shell or curl, so probe with node itself
HEALTHCHECK --interval=5m --timeout=5s --start-period=30s --start-interval=5s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 3000}/`, { signal: AbortSignal.timeout(4000) }).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT []
CMD [ "node", "app.js" ]
