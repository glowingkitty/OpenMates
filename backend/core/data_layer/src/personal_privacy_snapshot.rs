//! Internal authoritative Personal Memory snapshots and generation comparisons.
//! The snapshot holds the same owner-clock lock as the Directus implementation
//! and never reads Team memories or decrypts account data.

use std::{sync::Arc, time::Instant};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire};

#[derive(Deserialize)]
struct SnapshotRequest {
    user_id: String,
    known_generation: Option<String>,
}

/// Register the internal snapshot with an independent workload credential.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>) -> Router {
    Router::new()
        .route("/internal/v1/personal-privacy-snapshot", post(snapshot))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(Workload {
            pool,
            read_token: Arc::new(token),
            permits: Arc::new(Semaphore::new(2)),
        })
}

async fn snapshot(
    State(workload): State<Workload>,
    headers: HeaderMap,
    body: Result<Json<SnapshotRequest>, JsonRejection>,
) -> Result<Json<Value>, StatusCode> {
    workload.authorize(&headers)?;
    let Json(request) = body.map_err(|_| StatusCode::BAD_REQUEST)?;
    if request.user_id.is_empty()
        || request.user_id.encode_utf16().count() > 255
        || request
            .known_generation
            .as_ref()
            .is_some_and(|generation| generation.encode_utf16().count() > 100)
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let _permit = workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let data = tokio::time::timeout(REQUEST_TIMEOUT, read_snapshot(&workload.pool, request))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
    Ok(Json(json!({"data": data})))
}

fn unavailable(_: sqlx::Error) -> StatusCode {
    StatusCode::SERVICE_UNAVAILABLE
}

async fn read_snapshot(pool: &PgPool, request: SnapshotRequest) -> Result<Value, StatusCode> {
    let mut tx = pool.begin().await.map_err(unavailable)?;
    let started = Instant::now();
    let enforced = sqlx::query_scalar::<_, bool>(
        "SELECT count(*) = 4 FROM pg_trigger
         WHERE NOT tgisinternal AND tgenabled IN ('O', 'A') AND (
           (tgrelid = 'public.user_app_settings_and_memories'::regclass AND
            tgname IN ('personal_privacy_memory_generation', 'personal_privacy_memory_truncate')) OR
           (tgrelid = 'public.directus_users'::regclass AND tgname = 'personal_privacy_settings_generation') OR
           (tgrelid = to_regclass('public.personal_privacy_generations') AND tgname = 'personal_privacy_clock_reset')
         )",
    )
    .fetch_one(&mut *tx)
    .await
    .map_err(unavailable)?;
    if !enforced {
        tx.commit().await.map_err(unavailable)?;
        return Ok(json!({"supported": false}));
    }

    // The generation and both ciphertext reads share the lock held by writers'
    // AFTER triggers. Equality is acknowledged only while those triggers exist.
    let generation = sqlx::query_scalar::<_, Option<String>>(
        "SELECT public.openmates_lock_personal_privacy_generation($1)",
    )
    .bind(&request.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(unavailable)?
    .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    let generation_ms = started.elapsed().as_secs_f64() * 1000.0;
    if request.known_generation.as_deref() == Some(generation.as_str()) {
        tx.commit().await.map_err(unavailable)?;
        return Ok(json!({
            "supported": true,
            "privacy_generation": generation,
            "unchanged": true,
            "phase_durations_ms": {"generation_read": generation_ms, "snapshot_read": 0}
        }));
    }

    let read_started = Instant::now();
    let settings = sqlx::query_scalar::<_, Option<Value>>(
        "SELECT to_jsonb(encrypted_settings) FROM public.directus_users WHERE id = $1::text::uuid",
    )
    .bind(&request.user_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(unavailable)?
    .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    let memories = sqlx::query_scalar::<_, Value>(
        "SELECT coalesce(jsonb_agg(to_jsonb(memory) ORDER BY memory.updated_at DESC), '[]'::jsonb)
         FROM (
           SELECT id, app_id, item_type, item_key, encrypted_item_json, item_version, created_at, updated_at
           FROM public.user_app_settings_and_memories
           WHERE hashed_user_id = encode(sha256(convert_to($1, 'UTF8')), 'hex') AND hashed_team_id IS NULL
         ) AS memory",
    )
    .bind(&request.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(unavailable)?;
    let snapshot_ms = read_started.elapsed().as_secs_f64() * 1000.0;
    tx.commit().await.map_err(unavailable)?;
    Ok(json!({
        "supported": true,
        "privacy_generation": generation,
        "unchanged": false,
        "personal_memories": {"encrypted_settings": settings, "memories": memories},
        "phase_durations_ms": {"generation_read": generation_ms, "snapshot_read": snapshot_ms}
    }))
}
