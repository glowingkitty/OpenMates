//! Shared helpers for the parity tests: the two HTTP endpoints and the fixture database.
//!
//! Environment (set by the parity workflow):
//! - `OM_PARITY_DIRECTUS_URL`: Directus 11.5 with the pinned extensions;
//! - `OPENMATES_DATA_URL`: the Rust data layer;
//! - `INTERNAL_API_SHARED_TOKEN`: the extensions' internal service token;
//! - `OM_PARITY_DATABASE_URL`: owner login of the shared fixture database;
//! - `OPENMATES_DATA_<AREA>_TOKEN`: one bearer token per Rust workload.

#![allow(dead_code)]

use axum::body::{Body, to_bytes};
use hyper::client::conn::http1;
use hyper::{Method, Request, header};
use hyper_util::rt::TokioIo;
use serde_json::Value;
use sqlx::postgres::{PgPool, PgPoolOptions};
use tokio::net::TcpStream;

/// Largest response body a parity request reads.
const MAX_BODY: usize = 16 * 1024 * 1024;

/// One HTTP status and its parsed JSON body (`Value::Null` for an empty body).
#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub body: Value,
}

/// The fixture database and both endpoints of one parity run.
pub struct Parity {
    pub db: PgPool,
    directus: String,
    rust: String,
    internal_token: String,
}

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("parity test needs {name}"))
}

impl Parity {
    /// Connects to the fixture database; the session skips triggers like the Python scripts.
    pub async fn connect() -> Self {
        let db = PgPoolOptions::new()
            .max_connections(1)
            .after_connect(|conn, _| {
                Box::pin(async move {
                    sqlx::query("SET session_replication_role = 'replica'")
                        .execute(conn)
                        .await?;
                    Ok(())
                })
            })
            .connect(&env("OM_PARITY_DATABASE_URL"))
            .await
            .expect("fixture database");
        Self {
            db,
            directus: env("OM_PARITY_DIRECTUS_URL"),
            rust: std::env::var("OPENMATES_DATA_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:8073".into()),
            internal_token: env("INTERNAL_API_SHARED_TOKEN"),
        }
    }

    /// POSTs `body` to a Directus extension path such as `/chat-recovery-transaction`.
    pub async fn directus(&self, path: &str, body: &Value) -> Reply {
        post(
            &self.directus,
            path,
            "x-internal-service-token",
            &self.internal_token,
            body,
        )
        .await
    }

    /// POSTs `body` to a Rust route, authenticated with the token in `token_env`.
    pub async fn rust(&self, path: &str, token_env: &str, body: &Value) -> Reply {
        let bearer = format!("Bearer {}", env(token_env));
        post(&self.rust, path, "authorization", &bearer, body).await
    }

    /// Sends `method` to a Directus REST path (such as `PATCH /users/<id>`) as the fixture
    /// administrator, who logs in with the workflow's `DATABASE_ADMIN_*` credentials.
    pub async fn directus_admin(&self, method: Method, path: &str, body: &Value) -> Reply {
        let login = post(
            &self.directus,
            "/auth/login",
            "x-parity",
            "login",
            &serde_json::json!({
                "email": env("DATABASE_ADMIN_EMAIL"),
                "password": env("DATABASE_ADMIN_PASSWORD"),
            }),
        )
        .await;
        let token = login.body["data"]["access_token"]
            .as_str()
            .unwrap_or_else(|| panic!("Directus admin login failed: {}", login.body));
        send(
            method,
            &self.directus,
            path,
            "authorization",
            &format!("Bearer {token}"),
            body,
        )
        .await
    }

    /// Sends `method` to a Rust route, authenticated with the token in `token_env`.
    pub async fn rust_method(
        &self,
        method: Method,
        path: &str,
        token_env: &str,
        body: &Value,
    ) -> Reply {
        let bearer = format!("Bearer {}", env(token_env));
        send(method, &self.rust, path, "authorization", &bearer, body).await
    }

    /// Runs fixture SQL (several statements allowed, no parameters: synthetic values only).
    pub async fn exec(&self, sql: &str) {
        sqlx::raw_sql(sql)
            .execute(&self.db)
            .await
            .expect("fixture SQL");
    }

    /// Returns the rows of `select` as JSON objects, in the query's order.
    pub async fn rows(&self, select: &str) -> Vec<Value> {
        let wrapped =
            format!("SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) FROM ({select}) AS q");
        let value: Value = sqlx::query_scalar(&wrapped)
            .fetch_one(&self.db)
            .await
            .expect("fixture rows");
        match value {
            Value::Array(rows) => rows,
            other => panic!("rows query returned {other}"),
        }
    }
}

async fn post(base: &str, path: &str, auth_header: &str, auth_value: &str, body: &Value) -> Reply {
    send(Method::POST, base, path, auth_header, auth_value, body).await
}

async fn send(
    method: Method,
    base: &str,
    path: &str,
    auth_header: &str,
    auth_value: &str,
    body: &Value,
) -> Reply {
    let authority = base
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_owned();
    let socket = TcpStream::connect(&authority)
        .await
        .expect("endpoint reachable");
    let (mut client, connection) = http1::handshake(TokioIo::new(socket))
        .await
        .expect("HTTP handshake");
    tokio::spawn(connection);
    // A JSON null body means "no body": Directus rejects a literal `null` payload, and
    // DELETE requests carry none.
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, &authority)
        .header(header::CONNECTION, "close")
        .header(auth_header, auth_value);
    let payload = if body.is_null() {
        Body::empty()
    } else {
        builder = builder.header(header::CONTENT_TYPE, "application/json");
        Body::from(body.to_string())
    };
    let request = builder.body(payload).expect("request");
    let response = client.send_request(request).await.expect("response");
    let status = response.status().as_u16();
    let bytes = to_bytes(Body::new(response.into_body()), MAX_BODY)
        .await
        .expect("body");
    let body = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()))
    };
    Reply { status, body }
}

/// Replaces every string equal to a key of `known` with its placeholder, recursively, so
/// generated ids from the two runs compare equal.
pub fn normalize(value: &Value, known: &[(&str, &str)]) -> Value {
    match value {
        Value::String(text) => known.iter().find(|(actual, _)| actual == text).map_or_else(
            || value.clone(),
            |(_, placeholder)| Value::String((*placeholder).to_owned()),
        ),
        Value::Array(items) => {
            Value::Array(items.iter().map(|item| normalize(item, known)).collect())
        }
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| (key.clone(), normalize(item, known)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// Asserts both replies are equal and have `status`, naming `case` on failure.
pub fn assert_same(case: &str, directus: &Reply, rust: &Reply, status: u16) {
    assert_eq!(directus, rust, "{case}: Directus and Rust differ");
    assert_eq!(
        directus.status, status,
        "{case}: unexpected status, body {}",
        directus.body
    );
}
