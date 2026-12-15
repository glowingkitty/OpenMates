//! UniFFI wire adapter for the Apple platform HTTPS implementation.
//! Request scope, credentials, response admission and retry live in Rust.
//! Contract: specifications/architecture/client-core/specification.yml.
use crate::view_http::HttpFieldRecord;
use openmates_sdk::{
    client::{NativeHttpExecutor, NativeHttpRequest, NativeHttpResponse},
    error::{Error, Result},
};
use std::{
    future::Future,
    pin::Pin,
    sync::{Arc, Mutex},
};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

#[cfg(test)]
#[path = "view_native_http_tests.rs"]
mod tests;

/// One core-prepared HTTPS request. Contains transient credential material.
#[derive(uniffi::Record)]
pub struct ApplePlatformHttpRequest {
    /// API URL validated by the core.
    pub url: String,
    /// HTTP method already selected by the core.
    pub method: String,
    /// Prepared headers, including the sole cookie source for this request.
    pub headers: Vec<HttpFieldRecord>,
    /// Optional request bytes. They may contain plaintext.
    pub body: Option<Vec<u8>>,
    /// Absolute budget for the request and its response body in milliseconds.
    pub timeout_ms: u64,
}

/// The response to the original request, with platform redirects disabled.
#[derive(uniffi::Record)]
pub struct ApplePlatformHttpResponse {
    /// HTTP status code.
    pub status: u16,
    /// Response headers, with each Set-Cookie field preserved.
    pub headers: Vec<HttpFieldRecord>,
    /// Data read from the bounded response.
    pub body: Vec<u8>,
}

/// Execute prepared requests through the app's URLSession.
#[uniffi::export(foreign)]
pub trait ApplePlatformHttp: Send + Sync {
    /// Begin one request without blocking Rust. Swift owns the URLSession
    /// operation and observes the supplied cancellation handle.
    fn execute(
        &self,
        request: ApplePlatformHttpRequest,
        completion: Arc<ApplePlatformHttpCompletion>,
    );
}

/// Closed transport errors from the Apple networking stack.
#[derive(uniffi::Enum)]
pub enum ApplePlatformHttpFailure {
    /// The request was cancelled or its scope changed.
    Cancelled,
    /// The original URL was outside the configured API origin.
    Forbidden,
    /// No response could be received.
    Offline,
    /// A response exceeded its body limit or violated HTTP.
    InvalidResponse,
}

/// One reply and the cancellation signal for the same retained Rust request.
#[derive(uniffi::Object)]
pub struct ApplePlatformHttpCompletion {
    reply: Mutex<Option<oneshot::Sender<Result<NativeHttpResponse>>>>,
    cancel: CancellationToken,
}

#[uniffi::export]
impl ApplePlatformHttpCompletion {
    /// Wait until the bridge stops awaiting this operation. Cancel its
    /// URLSession task when this returns.
    pub async fn wait_until_finished(&self) {
        self.cancel.cancelled().await;
    }

    /// Deliver the original bounded HTTP reply once.
    pub fn succeed(&self, response: ApplePlatformHttpResponse) {
        self.finish(NativeHttpResponse::from_fields(
            response.status,
            response
                .headers
                .into_iter()
                .map(|field| (field.name, field.value)),
            Zeroizing::new(response.body),
        ));
    }

    /// Deliver a typed platform failure once.
    pub fn fail(&self, error: ApplePlatformHttpFailure) {
        self.finish(Err(match error {
            ApplePlatformHttpFailure::Cancelled => Error::Cancelled,
            ApplePlatformHttpFailure::Forbidden => Error::Forbidden,
            ApplePlatformHttpFailure::Offline => Error::Offline,
            ApplePlatformHttpFailure::InvalidResponse => Error::Protocol,
        }));
    }
}

impl ApplePlatformHttpCompletion {
    fn finish(&self, result: Result<NativeHttpResponse>) {
        if let Ok(mut reply) = self.reply.lock()
            && let Some(reply) = reply.take()
        {
            let _ = reply.send(result);
        }
    }
}

pub(crate) struct PlatformHttpBridge(pub(crate) Arc<dyn ApplePlatformHttp>);

impl NativeHttpExecutor for PlatformHttpBridge {
    fn execute(
        &self,
        request: NativeHttpRequest,
    ) -> Pin<Box<dyn Future<Output = Result<NativeHttpResponse>> + Send + '_>> {
        Box::pin(async move {
            let headers = request
                .headers
                .iter()
                .map(|(name, value)| {
                    Ok(HttpFieldRecord {
                        name: name.as_str().to_owned(),
                        value: value.to_str().map_err(|_| Error::Protocol)?.to_owned(),
                    })
                })
                .collect::<Result<Vec<_>>>()?;
            let timeout_ms =
                u64::try_from(request.timeout.as_millis()).map_err(|_| Error::Protocol)?;
            let (reply, received) = oneshot::channel();
            let cancel = CancellationToken::new();
            let _stop = cancel.clone().drop_guard();
            self.0.execute(
                ApplePlatformHttpRequest {
                    url: request.url.into(),
                    method: request.method.as_str().to_owned(),
                    headers,
                    body: request.body.map(|bytes| bytes.to_vec()),
                    timeout_ms,
                },
                Arc::new(ApplePlatformHttpCompletion {
                    reply: Mutex::new(Some(reply)),
                    cancel,
                }),
            );
            received.await.map_err(|_| Error::Offline)?
        })
    }
}
