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
    /// Malformed query parameter or filter (Directus InvalidQueryError).
    InvalidQuery(String),
    /// Malformed primary key (Directus InvalidPayloadError).
    InvalidPayload(String),
    /// SQL failed on the database (Directus returns INTERNAL_SERVER_ERROR).
    Internal,
    /// Pool exhausted or timeout; Python retries reads on 503 like for Directus load shedding.
    Unavailable,
}

impl GatewayError {
    /// Map a database failure: data errors are 500 as in Directus, outages are 503.
    pub(crate) fn from_sqlx(error: &sqlx::Error) -> Self {
        match error {
            sqlx::Error::Database(_) => Self::Internal,
            _ => Self::Unavailable,
        }
    }
}

impl IntoResponse for GatewayError {
    fn into_response(self) -> Response {
        let (status, message, code, reason) = match self {
            Self::Unauthorized => return StatusCode::UNAUTHORIZED.into_response(),
            Self::Forbidden => (
                StatusCode::FORBIDDEN,
                "You don't have permission to access this.".to_owned(),
                "FORBIDDEN",
                None,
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
