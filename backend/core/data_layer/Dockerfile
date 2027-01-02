FROM rust:1.98.1-slim-bookworm@sha256:ff521445a372125ed4f76e1453a1f8098f2d05332d1601d30db1c1f62757e730 AS build
WORKDIR /data-layer
COPY Cargo.toml Cargo.lock catalog.sql ./
COPY src ./src
RUN cargo build --locked --release --bins

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /data-layer/target/release/openmates-data-layer /usr/local/bin/
COPY --from=build /data-layer/target/release/openmates-schema /usr/local/bin/
COPY migrations /usr/local/share/openmates/migrations/
# Fixed path the CLI reads to apply migrations on a server without source.
COPY migrations /migrations/
# Committed baseline (catalog.json + postgres-schema.sql) read by `openmates-schema migrate`.
COPY schema /schema/
USER 65532:65532
ENV OPENMATES_DATA_BIND=0.0.0.0:8073
EXPOSE 8073
ENTRYPOINT ["/usr/local/bin/openmates-data-layer"]
