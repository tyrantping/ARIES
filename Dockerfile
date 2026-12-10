# ARIES MD — Docker image
FROM node:24-alpine

# Non-root user (alpine ships `node` uid 1000; use it).
WORKDIR /app

# Install dependencies first (better layer caching).
COPY package*.json ./
RUN npm ci --omit=dev

# Copy the bot. .dockerignore (if present) should exclude sessions/,
# data/, backups/, node_modules/ and .env — never bake secrets in.
COPY . .

# Persistent state: pairing/session files and bot data (toggles, proposals).
VOLUME ["/app/sessions", "/app/data"]

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "index.js"]
