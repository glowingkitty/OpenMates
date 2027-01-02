# Build from the repository root: docker build -f backend/core/timeline_service/Dockerfile .
FROM rust:1.98.1-slim-bookworm@sha256:ff521445a372125ed4f76e1453a1f8098f2d05332d1601d30db1c1f62757e730 AS source
WORKDIR /openmates/backend/core/timeline_service
COPY shared/config/answer_picture.schema.json shared/config/answer_picture_run.json /openmates/shared/config/
COPY packages/openmates-answer-picture /openmates/packages/openmates-answer-picture
COPY backend/core/timeline_service/Cargo.toml backend/core/timeline_service/Cargo.lock ./
COPY backend/core/timeline_service/src ./src
COPY backend/core/timeline_service/config ./config

FROM source AS build
RUN cargo build --locked --release

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
COPY --from=build /openmates/backend/core/timeline_service/target/release/openmates-timeline-service /usr/local/bin/
USER 65532:65532
ENV OPENMATES_TIMELINE_BIND=0.0.0.0:8095
EXPOSE 8095
ENTRYPOINT ["/usr/local/bin/openmates-timeline-service"]
