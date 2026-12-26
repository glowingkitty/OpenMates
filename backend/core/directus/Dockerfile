# syntax=docker/dockerfile:1.7
# OpenMates Directus 11.5 runtime with the internal chat-recovery extension.
# The extension is baked into the image so empty host/named volumes cannot mask it.
# Startup fails unless Directus loads the endpoint and internal auth fails closed.
# Container health additionally requires the recovery collections and indexes.

# Keep the Node 22 ABI used by Directus's native modules, with the Brotli fix
# (22.23.4) and the 11 Nov 2026 HTTP/2 memory-exhaustion fixes (22.23.5).
FROM node:22.23.5-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS patched-node
FROM directus/directus:11.5@sha256:23f2f526599bff1746121fd7e4e1101744661c7ce35d90370a738bc5c48bea3e

USER root
COPY --from=patched-node /usr/local/bin/node /usr/local/bin/node
# Fail the build if a future runtime replacement loses the security backport.
RUN node -e "require('node:assert/strict').equal(require('node:zlib').constants.BROTLI_DECODER_ERROR_FORMAT_BLOCK_SWITCH, -17)"
RUN apk add --no-cache curl postgresql-client \
    && mkdir -p /directus/uploads \
    && chown node:node /directus/uploads

COPY --chown=node:node extensions /directus/extensions
RUN mkdir -p /directus/extensions/personal-privacy-snapshot/dist \
    && cp /directus/extensions/personal-privacy-snapshot/src/*.js /directus/extensions/personal-privacy-snapshot/dist/ \
    && mkdir -p /directus/extensions/project-task-sync/dist \
    && cp /directus/extensions/project-task-sync/src/*.js /directus/extensions/project-task-sync/dist/ \
    && mkdir -p /directus/extensions/chat-sync/dist \
    && cp /directus/extensions/chat-sync/src/*.js /directus/extensions/chat-sync/dist/ \
    && mkdir -p /directus/extensions/chat-recovery-transaction/dist \
    && cp /directus/extensions/chat-recovery-transaction/src/*.js \
        /directus/extensions/chat-recovery-transaction/dist/ \
    && mkdir -p /directus/extensions/workflow-runtime-transaction/dist \
    && cp /directus/extensions/workflow-runtime-transaction/src/*.js \
        /directus/extensions/workflow-runtime-transaction/dist/ \
    && mkdir -p /directus/extensions/sub-chat-orchestration-transaction/dist \
    && cp /directus/extensions/sub-chat-orchestration-transaction/src/*.js \
        /directus/extensions/sub-chat-orchestration-transaction/dist/ \
    && mkdir -p /directus/extensions/anonymous-usage-transaction/dist \
    && cp /directus/extensions/anonymous-usage-transaction/src/*.js \
        /directus/extensions/anonymous-usage-transaction/dist/ \
    && mkdir -p /directus/extensions/provider-spend-transaction/dist \
    && cp /directus/extensions/provider-spend-transaction/src/*.js \
        /directus/extensions/provider-spend-transaction/dist/ \
    && mkdir -p /directus/extensions/embed-version-transaction/dist \
    && cp /directus/extensions/embed-version-transaction/src/*.js \
        /directus/extensions/embed-version-transaction/dist/ \
    && mkdir -p /directus/extensions/chat-archive-transaction/dist \
    && cp /directus/extensions/chat-archive-transaction/src/*.js \
        /directus/extensions/chat-archive-transaction/dist/ \
    && mkdir -p /directus/extensions/workflow-authoring-transaction/dist \
    && cp /directus/extensions/workflow-authoring-transaction/src/*.js \
        /directus/extensions/workflow-authoring-transaction/dist/ \
    && mkdir -p /directus/extensions/specification-transaction/dist \
    && cp /directus/extensions/specification-transaction/src/*.js \
        /directus/extensions/specification-transaction/dist/ \
    && mkdir -p /directus/extensions/storage-usage-metering/dist \
    && cp /directus/extensions/storage-usage-metering/src/*.js \
        /directus/extensions/storage-usage-metering/dist/ \
    && mkdir -p /directus/extensions/email-delivery-feedback/dist \
    && cp /directus/extensions/email-delivery-feedback/src/*.js \
        /directus/extensions/email-delivery-feedback/dist/

COPY --chmod=755 <<'START_SCRIPT' /usr/local/bin/openmates-directus-start
#!/bin/sh
set -eu

: "${INTERNAL_API_SHARED_TOKEN:?INTERNAL_API_SHARED_TOKEN is required}"
test -r /directus/extensions/chat-recovery-transaction/package.json
test -r /directus/extensions/chat-recovery-transaction/dist/index.js
test -r /directus/extensions/workflow-runtime-transaction/package.json
test -r /directus/extensions/workflow-runtime-transaction/dist/index.js
test -r /directus/extensions/sub-chat-orchestration-transaction/package.json
test -r /directus/extensions/sub-chat-orchestration-transaction/dist/index.js
test -r /directus/extensions/anonymous-usage-transaction/package.json
test -r /directus/extensions/anonymous-usage-transaction/dist/index.js
test -r /directus/extensions/embed-version-transaction/package.json
test -r /directus/extensions/embed-version-transaction/dist/index.js
test -r /directus/extensions/workflow-authoring-transaction/package.json
test -r /directus/extensions/workflow-authoring-transaction/dist/index.js
test -r /directus/extensions/specification-transaction/dist/index.js
test -r /directus/extensions/storage-usage-metering/package.json
test -r /directus/extensions/storage-usage-metering/dist/index.js
test -r /directus/extensions/email-delivery-feedback/package.json
test -r /directus/extensions/email-delivery-feedback/dist/index.js

node cli.js bootstrap
pm2-runtime start ecosystem.config.cjs &
directus_pid=$!
trap 'kill -TERM "$directus_pid" 2>/dev/null || true' INT TERM

# A slow computer needs minutes for the first start. Giving up early would restart
# the container forever, so wait as long as the health check's start period (10
# minutes); a process that ended is noticed at once.
endpoint_status=""
attempt=0
while [ "$attempt" -lt 300 ]; do
  if ! kill -0 "$directus_pid" 2>/dev/null; then
    wait "$directus_pid"
    exit 1
  fi
  endpoint_status="$(curl --silent --show-error --output /tmp/chat-recovery-startup.json \
    --write-out '%{http_code}' --request POST \
    --header 'Content-Type: application/json' \
    --data '{"operation":"list_available_jobs","data":{"protocol_version":1,"hashed_user_id":"0000000000000000000000000000000000000000000000000000000000000000","device_hash":"startup-check"}}' \
    http://127.0.0.1:8055/chat-recovery-transaction/ || true)"
  # No internal token is intentionally supplied. A loaded, fail-closed endpoint returns 401.
  if [ "$endpoint_status" = "401" ]; then
    break
  fi
  attempt=$((attempt + 1))
  sleep 2
done

if [ "$endpoint_status" != "401" ]; then
  echo "FATAL: chat-recovery-transaction endpoint failed startup verification (HTTP ${endpoint_status:-none})" >&2
  kill -TERM "$directus_pid" 2>/dev/null || true
  wait "$directus_pid" || true
  exit 1
fi

endpoint_status=""
attempt=0
while [ "$attempt" -lt 30 ]; do
  endpoint_status="$(curl --silent --show-error --output /tmp/embed-version-startup.json \
    --write-out '%{http_code}' \
    http://127.0.0.1:8055/embed-version-transaction/health || true)"
  if [ "$endpoint_status" = "401" ]; then
    break
  fi
  attempt=$((attempt + 1))
  sleep 2
done
if [ "$endpoint_status" != "401" ]; then
  echo "FATAL: embed-version-transaction endpoint failed startup verification (HTTP ${endpoint_status:-none})" >&2
  kill -TERM "$directus_pid" 2>/dev/null || true
  wait "$directus_pid" || true
  exit 1
fi

endpoint_status=""
attempt=0
while [ "$attempt" -lt 30 ]; do
  endpoint_status="$(curl --silent --show-error --output /tmp/anonymous-usage-startup.json \
    --write-out '%{http_code}' --request POST \
    --header 'Content-Type: application/json' \
    --data '{"operation":"health_check","data":{"protocol_version":1}}' \
    http://127.0.0.1:8055/anonymous-usage-transaction/ || true)"
  if [ "$endpoint_status" = "401" ]; then
    break
  fi
  attempt=$((attempt + 1))
  sleep 2
done
if [ "$endpoint_status" != "401" ]; then
  echo "FATAL: anonymous-usage-transaction endpoint failed startup verification (HTTP ${endpoint_status:-none})" >&2
  kill -TERM "$directus_pid" 2>/dev/null || true
  wait "$directus_pid" || true
  exit 1
fi

endpoint_status=""
attempt=0
while [ "$attempt" -lt 30 ]; do
  endpoint_status="$(curl --silent --show-error --output /tmp/sub-chat-orchestration-startup.json \
    --write-out '%{http_code}' --request POST \
    --header 'Content-Type: application/json' \
    --data '{"operation":"health_check","data":{"protocol_version":1}}' \
    http://127.0.0.1:8055/sub-chat-orchestration-transaction/ || true)"
  if [ "$endpoint_status" = "401" ]; then
    break
  fi
  attempt=$((attempt + 1))
  sleep 2
done
if [ "$endpoint_status" != "401" ]; then
  echo "FATAL: sub-chat-orchestration-transaction endpoint failed startup verification (HTTP ${endpoint_status:-none})" >&2
  kill -TERM "$directus_pid" 2>/dev/null || true
  wait "$directus_pid" || true
  exit 1
fi

endpoint_status=""
attempt=0
while [ "$attempt" -lt 30 ]; do
  endpoint_status="$(curl --silent --show-error --output /tmp/workflow-runtime-startup.json \
    --write-out '%{http_code}' --request POST \
    --header 'Content-Type: application/json' \
    --data '{"operation":"health_check","data":{"protocol_version":1}}' \
    http://127.0.0.1:8055/workflow-runtime-transaction/ || true)"
  if [ "$endpoint_status" = "401" ]; then
    break
  fi
  attempt=$((attempt + 1))
  sleep 2
done
if [ "$endpoint_status" != "401" ]; then
  echo "FATAL: workflow-runtime-transaction endpoint failed startup verification (HTTP ${endpoint_status:-none})" >&2
  kill -TERM "$directus_pid" 2>/dev/null || true
  wait "$directus_pid" || true
  exit 1
fi

endpoint_status="$(curl --silent --show-error --output /tmp/workflow-authoring-startup.json \
  --write-out '%{http_code}' --request POST \
  --header 'Content-Type: application/json' --data '{}' \
  http://127.0.0.1:8055/workflow-authoring-transaction/health || true)"
if [ "$endpoint_status" != "401" ]; then
  echo "FATAL: workflow-authoring-transaction endpoint failed startup verification (HTTP ${endpoint_status:-none})" >&2
  kill -TERM "$directus_pid" 2>/dev/null || true
  wait "$directus_pid" || true
  exit 1
fi

wait "$directus_pid"
START_SCRIPT

COPY --chmod=755 <<'HEALTH_SCRIPT' /usr/local/bin/openmates-directus-health
#!/bin/sh
set -eu

: "${INTERNAL_API_SHARED_TOKEN:?INTERNAL_API_SHARED_TOKEN is required}"
: "${DB_HOST:?DB_HOST is required}"
: "${DB_PORT:?DB_PORT is required}"
: "${DB_DATABASE:?DB_DATABASE is required}"
: "${DB_USER:?DB_USER is required}"
: "${DB_PASSWORD:?DB_PASSWORD is required}"

curl --fail --silent --show-error --output /tmp/chat-recovery-health.json \
  --request POST \
  --header 'Content-Type: application/json' \
  --header "X-Internal-Service-Token: ${INTERNAL_API_SHARED_TOKEN}" \
  --data '{"operation":"list_available_jobs","data":{"protocol_version":1,"hashed_user_id":"0000000000000000000000000000000000000000000000000000000000000000","device_hash":"health-check"}}' \
  http://127.0.0.1:8055/chat-recovery-transaction/

curl --fail --silent --show-error --output /tmp/workflow-runtime-health.json \
  --request POST \
  --header 'Content-Type: application/json' \
  --header "X-Internal-Service-Token: ${INTERNAL_API_SHARED_TOKEN}" \
  --data '{"operation":"health_check","data":{"protocol_version":1}}' \
  http://127.0.0.1:8055/workflow-runtime-transaction/

curl --fail --silent --show-error --output /tmp/workflow-authoring-health.json \
  --request POST --header 'Content-Type: application/json' \
  --header "X-Internal-Service-Token: ${INTERNAL_API_SHARED_TOKEN}" --data '{}' \
  http://127.0.0.1:8055/workflow-authoring-transaction/health

curl --fail --silent --show-error --output /tmp/sub-chat-orchestration-health.json \
  --request POST \
  --header 'Content-Type: application/json' \
  --header "X-Internal-Service-Token: ${INTERNAL_API_SHARED_TOKEN}" \
  --data '{"operation":"health_check","data":{"protocol_version":1}}' \
  http://127.0.0.1:8055/sub-chat-orchestration-transaction/

curl --fail --silent --show-error --output /tmp/anonymous-usage-health.json \
  --request POST \
  --header 'Content-Type: application/json' \
  --header "X-Internal-Service-Token: ${INTERNAL_API_SHARED_TOKEN}" \
  --data '{"operation":"health_check","data":{"protocol_version":1}}' \
  http://127.0.0.1:8055/anonymous-usage-transaction/

curl --fail --silent --show-error --output /tmp/embed-version-health.json \
  --header "X-Internal-Service-Token: ${INTERNAL_API_SHARED_TOKEN}" \
  http://127.0.0.1:8055/embed-version-transaction/health

index_count="$(PGCONNECT_TIMEOUT=5 PGPASSWORD="$DB_PASSWORD" psql \
  --host "$DB_HOST" --port "$DB_PORT" --username "$DB_USER" --dbname "$DB_DATABASE" \
  --tuples-only --no-align --command "
    SELECT count(*)
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (
        'chat_turn_preflights_owner_chat_turn_uq',
        'chat_turn_preflights_user_message_uq',
        'chat_turn_preflights_task_uq',
        'chat_turn_preflights_billing_uq',
        'chat_inference_outbox_preflight_uq',
        'chat_inference_outbox_task_uq',
        'chat_inference_outbox_billing_uq',
        'chat_recovery_jobs_owner_chat_turn_uq',
        'chat_recovery_jobs_preflight_uq',
        'chat_recovery_jobs_task_uq',
        'chat_recovery_jobs_assistant_message_uq',
        'chat_recovery_chat_deletion_owner_chat_uq',
        'chat_recovery_message_deletion_owner_message_uq',
        'chat_recovery_output_producer_child_ordinal_uq',
        'chat_recovery_output_producer_child_subject_uq',
        'chat_recovery_output_producer_output_ordinal_uq',
        'chat_recovery_legacy_batch_task_uq',
        'chat_recovery_legacy_broker_task_uq'
      );")"
test "$index_count" = "18"

workflow_index_count="$(PGCONNECT_TIMEOUT=5 PGPASSWORD="$DB_PASSWORD" psql \
  --host "$DB_HOST" --port "$DB_PORT" --username "$DB_USER" --dbname "$DB_DATABASE" \
  --tuples-only --no-align --command "
    SELECT count(*)
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (
        'workflow_triggers_due_claim_idx',
        'workflow_triggers_due_owner_idx',
        'workflow_runs_acceptance_identity_uq',
        'workflow_completion_notifications_run_id_uq',
        'workflow_completion_notifications_pending_idx',
        'workflow_chat_notifications_message_uq',
        'workflow_chat_notifications_pending_idx',
        'workflow_runs_digest_owner_order_idx',
        'workflow_event_receipts_trigger_event_uq',
        'workflow_template_projections_workflow_uq'
      );")"
test "$workflow_index_count" = "10"

sub_chat_index_count="$(PGCONNECT_TIMEOUT=5 PGPASSWORD="$DB_PASSWORD" psql \
  --host "$DB_HOST" --port "$DB_PORT" --username "$DB_USER" --dbname "$DB_DATABASE" \
  --tuples-only --no-align --command "
    SELECT count(*)
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (
        'sub_chat_orchestrations_owner_root_turn_uq',
        'sub_chat_orchestrations_owner_status_idx',
        'sub_chat_children_chat_uq',
        'sub_chat_children_orchestration_token_uq',
        'sub_chat_children_inference_task_uq',
        'sub_chat_children_orchestration_state_idx',
        'sub_chat_batches_orchestration_parent_id_uq',
        'sub_chat_batches_orchestration_claim_idx',
        'sub_chat_operations_identity_uq',
        'sub_chat_operations_orchestration_state_idx',
        'sub_chat_operations_charge_idx',
        'usage_charge_id_uq',
        'usage_user_root_created_idx',
        'usage_orchestration_created_idx',
        'billing_charge_identities_charge_uq',
        'billing_charge_identities_user_created_idx',
        'billing_reservations_charge_uq',
        'billing_reservations_subject_state_idx',
        'billing_reservations_review_due_idx',
        'billing_settlement_outbox_owner_open_idx',
        'billing_refund_identities_refund_uq',
        'billing_settlement_outbox_due_idx',
        'team_credit_events_event_uq',
        'team_usage_events_event_uq'
      );")"
test "$sub_chat_index_count" = "24"
HEALTH_SCRIPT

USER node
CMD ["/usr/local/bin/openmates-directus-start"]
HEALTHCHECK --interval=10s --timeout=8s --start-period=10m --retries=12 CMD ["/usr/local/bin/openmates-directus-health"]
