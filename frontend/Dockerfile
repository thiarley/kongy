# =============================================================================
# Kongy Frontend - Multi-stage Dockerfile
# Production: Nginx serving static files
# Development: Vite dev server with HMR
# =============================================================================

FROM node:22-alpine AS node-base

ARG NPM_REGISTRY=

RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then \
        export SSL_CERT_FILE=/run/secrets/registry_ca NODE_EXTRA_CA_CERTS=/run/secrets/registry_ca; \
    fi \
    && apk upgrade --no-cache \
    && npm install --global "npm@11.21.3" \
       ${NPM_REGISTRY:+--registry "$NPM_REGISTRY"}

# Build Stage
FROM node-base AS builder

WORKDIR /app

ARG NPM_REGISTRY=

# Copy package files
COPY package*.json ./

RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi

# Install dependencies needed for the production build
RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/registry_ca; fi \
    && npm ci

# Copy source files
COPY . .

# Build TypeScript and create production bundle
RUN npm run build

FROM node-base AS dev

WORKDIR /app

ARG NPM_REGISTRY=

# Copy package files
COPY package*.json ./

RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi

# Install all dependencies (including dev)
RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/registry_ca; fi \
    && npm ci

# Copy locales (needed for i18n)
COPY locales ./locales

# Expose Vite dev server port
EXPOSE 8081

# Start Vite dev server with host binding
CMD ["npm", "run", "dev", "--", "--host"]

# ============================================
# Production Stage (Nginx)
# ============================================
FROM nginx:1.30.8-alpine3.24@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3 AS production

RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export SSL_CERT_FILE=/run/secrets/registry_ca; fi \
    && apk upgrade --no-cache

# Copy built assets from builder
COPY --from=builder /app/dist /usr/share/nginx/html

# Copy nginx config
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Expose port 80
EXPOSE 80

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://127.0.0.1/ || exit 1
