//! Directus-compatible read gateway (`GET`/`SEARCH` on `/items/{collection}`,
//! `GET /items/{collection}/{id}`, `GET /users[/{id}]`) answered straight from Postgres.
//! One credential and one SELECT-only pool; Python keeps all authorization and only
//! reaches this workload with its own service token. Mutations (POST/PATCH/DELETE,
//! `write.rs`) use a second pool and token and reuse the catalog and error envelope. Spec: Directus 11.5 REST `/items` behaviour (see serialize.rs).

use crate::permits::BoundedAcquire;

mod catalog;
mod error;
mod now;
mod query;
mod serialize;
mod sql;
#[cfg(test)]
mod tests;
mod write;
mod write_error;
mod write_payload;
#[cfg(test)]
mod write_tests;

use std::sync::Arc;

use axum::{
    Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, Method, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::{any, patch, post},
};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{REQUEST_TIMEOUT, StartupError, authorize};
use catalog::{Catalog, Table};
use error::GatewayError;
use query::{MetaKind, Query};
use sql::Bind;

const BILLING_COLLECTIONS: &[&str] = &[
    "apple_iap_transactions",
    "billing_order_contexts",
    "billing_profiles",
    "creator_income",
    "credit_notes",
    "credit_purchase_settlements",
    "gift_cards",
    "invoice_ciphertext_versions",
    "invoices",
    "pending_bank_transfers",
    "redeemed_gift_cards",
    "referral_attributions",
    "referral_campaigns",
    "referral_profiles",
    "referral_rewards",
];
type WriterSettings = (PgPool, Zeroizing<String>);

/// Shared state of the gateway routes.
#[derive(Clone)]
struct Gateway {
    pool: PgPool,
    token: Arc<Zeroizing<String>>,
    catalog: Arc<Catalog>,
    permits: Arc<Semaphore>,
    default_limit: i64,
    /// Mutation workload (`POST`/`PATCH`/`DELETE`); `None` leaves the gateway read-only.
    writer: Option<write::Writer>,
    write_scope: Option<&'static [&'static str]>,
}

impl Gateway {
    fn items_table(&self, name: &str) -> Option<&Table> {
        if self.write_scope.is_some_and(|scope| !scope.contains(&name)) {
            return None;
        }
        self.catalog.items_table(name)
    }
}

/// Connection budget of the gateway pool.
pub(crate) const CONNECTIONS: u32 = 8;

/// Connection budget of the mutation pool (one transaction per request).
pub(crate) const WRITE_CONNECTIONS: u32 = 4;

/// Build the gateway router; loads the catalog from the gateway's own pool.
///
/// # Errors
/// [`StartupError::Database`] when the catalog cannot be read.
pub(crate) async fn router(
    pool: PgPool,
    token: Zeroizing<String>,
    default_limit: i64,
    writer: Option<WriterSettings>,
    billing_writer: Option<WriterSettings>,
) -> Result<Router, StartupError> {
    let catalog = catalog::load(&pool).await?;
    let state = Gateway {
        pool,
        token: Arc::new(token),
        catalog: Arc::new(catalog),
        permits: Arc::new(Semaphore::new(CONNECTIONS as usize)),
        default_limit,
        writer: writer.map(|(pool, token)| write::Writer {
            pool,
            token: Arc::new(token),
        }),
        write_scope: None,
    };
    let standard = Router::new()
        .route("/items/{collection}", any(collection_route))
        .route("/items/{collection}/{id}", any(item_route))
        .route("/users", any(users_route))
        .route("/users/{id}", any(user_route))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(state.clone());
    let Some((pool, token)) = billing_writer else {
        return Ok(standard);
    };
    let billing_state = Gateway {
        writer: Some(write::Writer {
            pool,
            token: Arc::new(token),
        }),
        write_scope: Some(BILLING_COLLECTIONS),
        ..state
    };
    Ok(standard.merge(
        Router::new()
            .route(
                "/internal/v1/billing-items/{collection}",
                post(collection_route)
                    .patch(collection_route)
                    .delete(collection_route),
            )
            .route(
                "/internal/v1/billing-items/{collection}/{id}",
                patch(item_route).delete(item_route),
            )
            .layer(DefaultBodyLimit::max(1024 * 1024))
            .with_state(billing_state),
    ))
}

/// Resolve the query for a request: URL parameters for GET, `{"query": ...}` for SEARCH.
fn request_query(method: &Method, uri: &Uri, body: &Bytes) -> Result<Query, GatewayError> {
    if method == Method::GET {
        return Query::from_value(&query::parse_qs(uri.query().unwrap_or("")));
    }
    if method.as_str() == "SEARCH" {
        let parsed: serde_json::Value = serde_json::from_slice(body)
            .map_err(|_| GatewayError::InvalidQuery("Invalid JSON body".to_owned()))?;
        return Query::from_value(parsed.get("query").unwrap_or(&serde_json::Value::Null));
    }
    Err(GatewayError::Forbidden)
}

fn is_mutation(method: &Method) -> bool {
    matches!(*method, Method::POST | Method::PATCH | Method::DELETE)
}

/// Check the read token for reads and the separate write token for mutations; a
/// mutation without a configured writer is FORBIDDEN, never silently read-only.
fn authorize_for(
    gateway: &Gateway,
    headers: &HeaderMap,
    mutating: bool,
) -> Result<(), GatewayError> {
    if !mutating {
        return authorize(headers, &gateway.token).map_err(|_| GatewayError::Unauthorized);
    }
    let writer = gateway.writer.as_ref().ok_or(GatewayError::Forbidden)?;
    authorize(headers, &writer.token).map_err(|_| GatewayError::Unauthorized)
}

async fn collection_route(
    State(gateway): State<Gateway>,
    method: Method,
    Path(collection): Path<String>,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, GatewayError> {
    let mutating = is_mutation(&method);
    authorize_for(&gateway, &headers, mutating)?;
    let table = gateway
        .items_table(&collection)
        .ok_or(GatewayError::Forbidden)?;
    if let (true, Some(writer)) = (mutating, &gateway.writer) {
        return write::collection(&gateway, writer, table, &method, &uri, &body).await;
    }
    let query = request_query(&method, &uri, &body)?;
    read(&gateway, table, &query, None).await
}

async fn item_route(
    State(gateway): State<Gateway>,
    method: Method,
    Path((collection, id)): Path<(String, String)>,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, GatewayError> {
    let mutating = is_mutation(&method);
    authorize_for(&gateway, &headers, mutating)?;
    let table = gateway
        .items_table(&collection)
        .ok_or(GatewayError::Forbidden)?;
    if let (true, Some(writer)) = (mutating, &gateway.writer) {
        return write::item(&gateway, writer, table, &method, &id, &uri, &body).await;
    }
    let query = request_query(&method, &uri, &Bytes::new())?;
    read(&gateway, table, &query, Some(&id)).await
}

async fn users_route(
    State(gateway): State<Gateway>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, GatewayError> {
    authorize(&headers, &gateway.token).map_err(|_| GatewayError::Unauthorized)?;
    let table = gateway
        .catalog
        .users_table()
        .ok_or(GatewayError::Forbidden)?;
    let query = request_query(&method, &uri, &body)?;
    read(&gateway, table, &query, None).await
}

async fn user_route(
    State(gateway): State<Gateway>,
    method: Method,
    Path(id): Path<String>,
    uri: Uri,
    headers: HeaderMap,
) -> Result<Response, GatewayError> {
    authorize(&headers, &gateway.token).map_err(|_| GatewayError::Unauthorized)?;
    let table = gateway
        .catalog
        .users_table()
        .ok_or(GatewayError::Forbidden)?;
    let query = request_query(&method, &uri, &Bytes::new())?;
    read(&gateway, table, &query, Some(&id)).await
}

fn bind_all<'q>(
    mut statement: sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments>,
    binds: &[Bind],
) -> sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments> {
    for bind in binds {
        statement = match bind {
            Bind::Text(value) => statement.bind(value.clone()),
            Bind::List(values) => statement.bind(values.clone()),
        };
    }
    statement
}

async fn count(pool: &PgPool, sql: &str, binds: &[Bind]) -> Result<i64, GatewayError> {
    let row = bind_all(sqlx::query(sql), binds)
        .fetch_one(pool)
        .await
        .map_err(|error| GatewayError::from_sqlx(&error))?;
    let text: String = sqlx::Row::try_get(&row, 0).map_err(|_| GatewayError::Internal)?;
    text.parse().map_err(|_| GatewayError::Internal)
}

/// Run one planned read and render the Directus response body.
async fn read(
    gateway: &Gateway,
    table: &Table,
    query: &Query,
    key: Option<&str>,
) -> Result<Response, GatewayError> {
    let plan = sql::plan(table, query, gateway.default_limit, key)?;
    let _permit = gateway
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| GatewayError::Unavailable)?;
    let work = async {
        let rows = bind_all(sqlx::query(&plan.sql), &plan.binds)
            .fetch_all(&gateway.pool)
            .await
            .map_err(|error| GatewayError::from_sqlx(&error))?;
        let mut encoded = Vec::with_capacity(rows.len());
        for row in &rows {
            encoded.push(serialize::encode_row(&plan.cols, row)?);
        }
        let mut meta = Vec::new();
        for kind in &query.meta {
            let (name, value) = match kind {
                MetaKind::Total => (
                    "total_count",
                    count(&gateway.pool, &sql::total_count_sql(table), &[]).await?,
                ),
                MetaKind::Filter => (
                    "filter_count",
                    count(&gateway.pool, &plan.count_sql, &plan.binds).await?,
                ),
            };
            meta.push(format!("\"{name}\":{value}"));
        }
        Ok::<_, GatewayError>((encoded, meta))
    };
    let (encoded, meta) = tokio::time::timeout(REQUEST_TIMEOUT, work)
        .await
        .map_err(|_| GatewayError::Unavailable)??;
    let data = if key.is_some() {
        // Directus readOne turns "no row" into FORBIDDEN so existence stays private.
        encoded.into_iter().next().ok_or(GatewayError::Forbidden)?
    } else {
        format!("[{}]", encoded.join(","))
    };
    let body = if meta.is_empty() {
        format!("{{\"data\":{data}}}")
    } else {
        format!("{{\"meta\":{{{}}},\"data\":{data}}}", meta.join(","))
    };
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        body,
    )
        .into_response())
}
