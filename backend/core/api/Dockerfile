# Dockerfile for the FastAPI API service
# This Dockerfile sets up the Python environment, copies the application code,
# and prepares the container to run the Uvicorn server.

# The voice engine answers simple questions inside a live call (one process per call).
# It is compiled on the builder's own processor, also for the other one: no slow emulation.
FROM --platform=$BUILDPLATFORM rust:1.98.1-slim-bookworm@sha256:ff521445a372125ed4f76e1453a1f8098f2d05332d1601d30db1c1f62757e730 AS voice-engine
ARG TARGETARCH
WORKDIR /openmates/backend/core/voice_engine
COPY shared/config/answer_picture.schema.json shared/config/answer_picture_run.json /openmates/shared/config/
COPY packages/openmates-answer-picture /openmates/packages/openmates-answer-picture
COPY backend/core/voice_engine/Cargo.toml backend/core/voice_engine/Cargo.lock ./
COPY backend/core/voice_engine/src ./src
RUN set -eu; \
    own="$(dpkg --print-architecture)"; \
    case "${TARGETARCH:-$own}" in \
        amd64) cpu=x86_64; package=gcc-x86-64-linux-gnu; variable=X86_64 ;; \
        arm64) cpu=aarch64; package=gcc-aarch64-linux-gnu; variable=AARCH64 ;; \
        *) echo "Unsupported processor: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    if [ "${TARGETARCH:-$own}" != "$own" ]; then \
        apt-get update; \
        apt-get install -y --no-install-recommends "$package" "libc6-dev-$TARGETARCH-cross"; \
        rustup target add "$cpu-unknown-linux-gnu"; \
        export "CARGO_TARGET_${variable}_UNKNOWN_LINUX_GNU_LINKER=$cpu-linux-gnu-gcc"; \
    fi; \
    cargo build --locked --release --target "$cpu-unknown-linux-gnu"; \
    mv "target/$cpu-unknown-linux-gnu/release/openmates-voice-engine" /openmates/openmates-voice-engine

FROM python:3.13-slim

# Set the working directory in the container
# PYTHONPATH will be set to /app, and the 'backend' module will reside in /app/backend
WORKDIR /app

# Install system dependencies required by the application
# git is needed for installing packages from GitHub (e.g., toon-format)
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl git ffmpeg gosu libbrotli1 && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

# Use the same UID and GID as the core Vault handoff and worker account.
RUN groupadd --gid 1000 celeryuser && \
    useradd --uid 1000 --gid celeryuser --create-home --shell /usr/sbin/nologin celeryuser

# Copy the requirements file from its location within the backend/core/api directory
# (relative to the new build context, which is the project root)
COPY backend/core/api/requirements.txt requirements.txt

# Install Python dependencies
RUN pip install --no-cache-dir -r requirements.txt
# Pillow wheels bundle an unpatched Brotli decoder; swap in the patched system one.
COPY backend/core/api/docker/replace_pillow_brotli.py /tmp/replace_pillow_brotli.py
RUN python /tmp/replace_pillow_brotli.py && rm /tmp/replace_pillow_brotli.py

# Copy the entire 'backend' directory from the host into '/app/backend' in the image.
# This makes the 'backend' module available for import.
COPY backend /app/backend
COPY shared/events/openmates_events.yml /app/shared/events/openmates_events.yml
COPY shared/config/authored_result_types.json /app/shared/config/authored_result_types.json
COPY shared/config/sheet_formatting.schema.json /app/shared/config/sheet_formatting.schema.json
COPY scripts/verify_storage_lifecycle_api.py /app/scripts/verify_storage_lifecycle_api.py
COPY scripts/verify_storage_replication_cli_chat.py /app/scripts/verify_storage_replication_cli_chat.py
COPY scripts/audit_object_storage_inventory.py /app/scripts/audit_object_storage_inventory.py
COPY scripts/storage_rollout.py /app/scripts/storage_rollout.py
COPY scripts/storage_runtime_inventory.py /app/scripts/storage_runtime_inventory.py
COPY config/media_encryption_rollout.yml /app/config/media_encryption_rollout.yml
COPY frontend/apps/web_app/static/favicon.png /app/frontend/apps/web_app/static/favicon.png
COPY frontend/packages/ui/src/i18n/locales /app/frontend/packages/ui/src/i18n/locales

COPY --from=voice-engine /openmates/openmates-voice-engine /usr/local/bin/openmates-voice-engine

# Runtime-owned directories also seed fresh Docker volumes with the right owner.
RUN install -d -o celeryuser -g celeryuser -m 0750 /app/logs /app/backend/core/api/logs /app/data/apps-recommendations

# Set environment variables for Python
# Keep revision metadata out of the system and Python dependency layers.
ARG BUILD_COMMIT_SHA=""
ENV BUILD_COMMIT_SHA=${BUILD_COMMIT_SHA}
ENV PYTHONUNBUFFERED=1
ENV PYTHONDONTWRITEBYTECODE=1
# Set PYTHONPATH to /app. Python will look for modules in /app.
# Since 'backend' is copied to /app/backend, 'import backend' will work.
ENV PYTHONPATH "/app"

# Expose the port the API will run on
EXPOSE 8000

USER celeryuser

# Default command to run the application.
# This is typically overridden by the 'command' in docker-compose.yml.
# It correctly refers to the main application module path.
# SECURITY: Only trust X-Forwarded-For from Docker bridge network (reverse proxy).
# Never use '*' — it allows any client to spoof their IP and bypass rate limits.
CMD ["uvicorn", "backend.core.api.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "172.16.0.0/12"]
