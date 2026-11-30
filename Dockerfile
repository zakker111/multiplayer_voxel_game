# Multi-stage Docker build for Voxel FPS (Vite + Express + WebSocket)
FROM node:26-alpine AS builder

WORKDIR /app

# Copy dependency manifests
COPY package*.json ./

# Install dependencies (dev deps included: Vite and esbuild run the build)
RUN npm ci

# Copy source code and build config. .dockerignore keeps .git, node_modules,
# .tools, dist, logs and local host state out of this context.
COPY . .

# Build Vite client and esbuild server into dist/
RUN npm run build:prod

# Production runner stage
FROM node:26-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

# dependencies/ is only what the server imports (express, ws): the client
# libraries and type packages are devDependencies because Vite bundles them
# into dist/assets during the build.
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/dist ./dist

# Install runtime dependencies only; no build toolchain belongs in this image.
RUN npm ci --omit=dev && npm cache clean --force

# Runtime state (bans.json, an optional LOG_FILE) is written relative to the
# working directory, so hand /app to the unprivileged `node` user instead of
# letting the game loop run as root.
RUN chown node:node /app
USER node

# Expose game HTTP & WebSocket port
EXPOSE 3000

# Liveness: the same endpoint the deploy probes use, so a wedged event loop is
# reported unhealthy instead of "container up". node:26 ships a global fetch,
# so the check needs no extra binary.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# Start server
CMD ["node", "dist/server.cjs"]
