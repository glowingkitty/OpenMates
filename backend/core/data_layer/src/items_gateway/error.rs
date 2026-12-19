//! Directus-style error envelopes for the items gateway.
//! Callers (`return_none_on_403`, field-set fallbacks) key on status codes, so
//! status, `errors[].message` and `extensions.code` mirror Directus 11.5
//! (`@directus/errors`: ForbiddenError, InvalidQueryError, InvalidPayloadError).

use axum::{
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::json;

/// Failure of one gateway request, rendered as the Directus error envelope.
#[derive(Debug)]
pub(crate) enum GatewayError {
    /// Missing or wrong service token (plain 401, never a Directus TOKEN_EXPIRED body).
    Unauthorized,
    /// Unknown collection/field or an item that does not exist (Directus ForbiddenError).
    Forbidden,
    /// Directus ForbiddenError with a reason (e.g. unknown fields from `processAst`):
    /// the reason is both the message and `extensions.reason`.
    ForbiddenReason(String),
    /// Malformed query parameter or filter (Directus InvalidQueryError).
    InvalidQuery(String),
    /// Malformed primary key (Directus InvalidPayloadError).
    InvalidPayload(String),
    /// The gateway itself failed (Directus returns INTERNAL_SERVER_ERROR).
    Internal,
    /// Postgres refused a statement with an error Directus does not translate
    /// (a trigger's RAISE, a bad cast). Directus answers its admin callers with
    /// knex's `<sql> - <postgres message>`; the gateway's callers are all
    /// service tokens, so it returns the Postgres message, the part callers and
    /// logs can act on, without rendering SQL text.
    DatabaseRejected(String),
    /// Pool exhausted or timeout; Python retries reads on 503 like for Directus load shedding.
    Unavailable,
    /// One or more translated Directus errors with their own status and extensions
    /// (RECORD_NOT_UNIQUE, NOT_NULL_VIOLATION, FAILED_VALIDATION, ...). The response
    /// status is the first error's status, as in Directus' error handler.
    Directus(Vec<DirectusError>),
}

/// One `errors[]` entry of a translated Directus error.
#[derive(Debug)]
pub(crate) struct DirectusError {
    /// HTTP status of the error class.
    pub(crate) status: StatusCode,
    /// Directus' exact message text.
    pub(crate) message: String,
    /// Stable `extensions.code`.
    pub(crate) code: &'static str,
    /// Extra `extensions` keys (`collection`, `field`, `type`), `code` is appended.
    pub(crate) extensions: serde_json::Map<String, serde_json::Value>,
}

impl DirectusError {
    /// Build an error whose extensions are the given `(key, value)` pairs.
    pub(crate) fn new(
        status: StatusCode,
        code: &'static str,
        message: String,
        extensions: &[(&str, serde_json::Value)],
    ) -> Self {
        Self {
            status,
            message,
            code,
            extensions: extensions
                .iter()
                .map(|(key, value)| ((*key).to_owned(), value.clone()))
                .collect(),
        }
    }
}

impl GatewayError {
    /// Map a database failure: data errors are 500 as in Directus, outages are 503.
    pub(crate) fn from_sqlx(error: &sqlx::Error) -> Self {
        match error {
            sqlx::Error::Database(database) => {
                Self::DatabaseRejected(database.message().to_owned())
            }
            _ => Self::Unavailable,
        }
    }
}

impl IntoResponse for GatewayError {
    fn into_response(self) -> Response {
        let (status, message, code, reason) = match self {
            Self::Directus(errors) => {
                let status = errors
                    .first()
                    .map_or(StatusCode::INTERNAL_SERVER_ERROR, |error| error.status);
                let entries: Vec<serde_json::Value> = errors
                    .into_iter()
                    .map(|mut error| {
                        error
                            .extensions
                            .insert("code".to_owned(), json!(error.code));
                        json!({ "message": error.message, "extensions": error.extensions })
                    })
                    .collect();
                return (
                    status,
                    [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
                    json!({ "errors": entries }).to_string(),
                )
                    .into_response();
            }
            Self::Unauthorized => return StatusCode::UNAUTHORIZED.into_response(),
            Self::Forbidden => (
                StatusCode::FORBIDDEN,
                "You don't have permission to access this.".to_owned(),
                "FORBIDDEN",
                None,
            ),
            Self::ForbiddenReason(reason) => (
                StatusCode::FORBIDDEN,
                reason.clone(),
                "FORBIDDEN",
                Some(reason),
            ),
            Self::InvalidQuery(reason) => (
                StatusCode::BAD_REQUEST,
                format!("Invalid query. {reason}."),
                "INVALID_QUERY",
                Some(reason),
            ),
            Self::InvalidPayload(reason) => (
                StatusCode::BAD_REQUEST,
                format!("Invalid payload. {reason}."),
                "INVALID_PAYLOAD",
                Some(reason),
            ),
            Self::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "An unexpected error occurred.".to_owned(),
                "INTERNAL_SERVER_ERROR",
                None,
            ),
            Self::DatabaseRejected(message) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                message,
                "INTERNAL_SERVER_ERROR",
                None,
            ),
            Self::Unavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "Service unavailable.".to_owned(),
                "SERVICE_UNAVAILABLE",
                None,
            ),
        };
        let extensions = match reason {
            Some(reason) => json!({ "reason": reason, "code": code }),
            None => json!({ "code": code }),
        };
        let body = json!({ "errors": [{ "message": message, "extensions": extensions }] });
        (
            status,
            [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
            body.to_string(),
        )
            .into_response()
    }
}
