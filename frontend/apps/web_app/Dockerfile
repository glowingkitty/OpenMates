# Multi-stage Dockerfile for SvelteKit webapp
# Stage 1: Build the application using pnpm
FROM --platform=$BUILDPLATFORM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS rust-builder

# Set working directory
WORKDIR /app

# Rust toolchain and wasm-bindgen for the web client core. Sign-in and signup run
# only through the Rust core, so an image built without it cannot sign anyone in.
# Same pins as scripts/vercel-build.mjs (production web build).
ARG RUST_TOOLCHAIN=1.98.1
ARG WASM_BINDGEN_VERSION=0.2.129
ARG WASM_BINDGEN_MUSL_SHA256=82d12bb940e2d4e72e0d5605387fc1b8ca179044e012b620f0ce4e7440e8320e
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH RUSTUP_TOOLCHAIN=${RUST_TOOLCHAIN}
RUN apk add --no-cache curl build-base clang lld && \
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none && \
    rustup toolchain install "${RUST_TOOLCHAIN}" --profile minimal --target wasm32-unknown-unknown && \
    if [ "$(uname -m)" = "x86_64" ]; then \
      archive="wasm-bindgen-${WASM_BINDGEN_VERSION}-x86_64-unknown-linux-musl"; \
      curl --proto '=https' --tlsv1.2 -sSfL -o /tmp/wb.tar.gz "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/${WASM_BINDGEN_VERSION}/${archive}.tar.gz" && \
      echo "${WASM_BINDGEN_MUSL_SHA256}  /tmp/wb.tar.gz" | sha256sum -c - && \
      tar -xzf /tmp/wb.tar.gz -C /tmp && install -m 0755 "/tmp/${archive}/wasm-bindgen" /opt/cargo/bin/wasm-bindgen && \
      rm -rf /tmp/wb.tar.gz "/tmp/${archive}"; \
    else \
      cargo install wasm-bindgen-cli --version "${WASM_BINDGEN_VERSION}" --locked; \
    fi && \
    wasm-bindgen --version

# Rust workspace for the client core (members live in packages/ and frontend/packages/)
COPY Cargo.toml Cargo.lock ./
COPY packages ./packages

COPY frontend/packages/openmates-tui-native/Cargo.toml ./frontend/packages/openmates-tui-native/Cargo.toml
COPY frontend/apps/web_app/scripts/build-rust-core-web.mjs ./frontend/apps/web_app/scripts/
RUN node frontend/apps/web_app/scripts/build-rust-core-web.mjs /app/target/web-rust-core-pkg

FROM --platform=$BUILDPLATFORM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.23.0 --activate

# Copy workspace configuration files
COPY pnpm-workspace.yaml ./
COPY package.json ./
COPY pnpm-lock.yaml* ./

# Copy backend directories needed for metadata generation
# The metadata generation scripts read backend app.yml and provider YAML files.
COPY backend/apps ./backend/apps
COPY backend/providers ./backend/providers
# The documentation takes facts from these source files.
COPY backend/shared/python_utils/connected_account_registry.py backend/shared/python_utils/server_policy.py ./backend/shared/python_utils/
COPY docs ./docs
COPY shared/config ./shared/config
COPY shared/docs ./shared/docs

# Copy frontend packages (needed for workspace dependencies)
COPY frontend/packages ./frontend/packages
COPY frontend/apps/web_app ./frontend/apps/web_app

# Install dependencies using pnpm
# This installs dependencies for the entire workspace
# The prepare script will run generate-apps-metadata.js which needs backend/apps
RUN pnpm install --frozen-lockfile

# Build the webapp
# The build command runs from the web_app directory
WORKDIR /app/frontend/apps/web_app

# Use the Docker-specific Svelte configuration for the build
# This swaps the Vercel adapter for the static adapter without changing the repo file
RUN cp svelte.config.docker.js svelte.config.js

# Build the webapp with the modified config
# VITE_API_URL will be embedded into the JavaScript bundle during this step
# serve compresses responses at runtime; avoid the static adapter's unbounded
# parallel gzip/Brotli precompression after the memory-intensive Vite build.
# Keep the Rust toolchain and compiled dependencies outside the JavaScript build.
COPY --from=rust-builder /app/target/web-rust-core-pkg /app/target/web-rust-core-pkg
# Build arguments for self-hosted deployments
# VITE_API_URL: The full URL to your API server (e.g., http://192.168.1.100:8000)
# VITE_UPLOAD_URL: The full URL to the upload server (e.g., https://upload.example.com)
# These must be set at build time as Vite embeds them into the JavaScript bundle
ARG VITE_API_URL
ARG VITE_ENV
ARG VITE_UPLOAD_URL
ARG VITE_UPLOAD_URL_DEV
ARG VITE_UPLOAD_URL_PROD
ARG BUILD_COMMIT_SHA
ARG BUILD_COMMIT_MESSAGE
ARG BUILD_BRANCH
ARG BUILD_TIMESTAMP
ARG BUILD_VERSION_TAG

# Set environment variables from build args for Vite to use during build
ENV VITE_API_URL=${VITE_API_URL}
ENV VITE_ENV=${VITE_ENV}
ENV VITE_UPLOAD_URL=${VITE_UPLOAD_URL}
ENV VITE_UPLOAD_URL_DEV=${VITE_UPLOAD_URL_DEV}
ENV VITE_UPLOAD_URL_PROD=${VITE_UPLOAD_URL_PROD}
ENV BUILD_COMMIT_SHA=${BUILD_COMMIT_SHA}
ENV BUILD_COMMIT_MESSAGE=${BUILD_COMMIT_MESSAGE}
ENV BUILD_BRANCH=${BUILD_BRANCH}
ENV BUILD_TIMESTAMP=${BUILD_TIMESTAMP}
ENV BUILD_VERSION_TAG=${BUILD_VERSION_TAG}
ENV NODE_OPTIONS=--max-old-space-size=6144
ENV OPENMATES_RUST_CORE_PKG=/app/target/web-rust-core-pkg VITE_OPENMATES_RUST_CORE=1

RUN OPENMATES_CI_PRECOMPRESS=0 pnpm build

# Stage 2: Serve the built application with a simple HTTP server
# Using serve package for lightweight static file serving
FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

# Install wget for health checks and serve for static file serving
RUN apk add --no-cache wget && \
    npm install -g serve@14.2.3

# Copy built files from builder stage
# SvelteKit with adapter-static outputs to 'build' directory
COPY --from=builder /app/frontend/apps/web_app/build /app/build

# Set working directory to the build directory
WORKDIR /app/build

USER node

# Expose port 5173 (Vite's default port, commonly used for frontend apps)
# Note: Port 3000 is used by Grafana
EXPOSE 5173

# Health check endpoint
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost:5173/ || exit 1

# Serve the static files
# -s: Single-page application mode (fallback to index.html for all routes)
# -l: Listen on all interfaces (0.0.0.0)
# -p: Port 5173 (Vite's default port)
CMD ["serve", "-s", ".", "-l", "5173"]
