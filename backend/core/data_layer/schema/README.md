# Committed schema baseline

`catalog.json` and `postgres-schema.sql` are the output of
`backend/core/data_layer/capture_schema.py` (workflow `rust-data-layer-schema.yml`,
artifact `isolated-postgres-schema-baseline`). `openmates-schema migrate` loads them into an
empty database or adopts an existing one, then applies `../migrations`. Refresh both files
together whenever a capture changes; never edit them by hand.
