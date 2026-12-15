//! Native HTTP execution for the shared client core.
//! A Watch can execute already prepared requests in URLSession while the core
//! retains scope, cookie, body, protocol and response admission policy.
//! Contract: specifications/architecture/client-core/specification.yml.
use crate::error::{Error, Result};
use reqwest::{
    Method, ResponseBuilderExt,
    header::{HeaderMap, HeaderName, HeaderValue},
};
use std::{future::Future, pin::Pin, sync::Arc, time::Duration};
use tungstenite::http;
use zeroize::Zeroizing;

#[cfg(test)]
#[path = "native_http_tests.rs"]
mod tests;

const TIMEOUT: Duration = Duration::from_secs(60);
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

/// Wire inputs prepared by one native core client for its configured HTTPS origin.
/// Headers may contain credentials, and the body may contain plaintext. An
/// executor must keep them out of telemetry and avoid ambient credentials.
pub struct NativeHttpRequest {
    /// Validated API URL, including any query prepared by the core.
    pub url: url::Url,
    /// HTTP method selected by the requesting core capability.
    pub method: Method,
    /// Prepared headers, including the client's own cookie jar.
    pub headers: HeaderMap,
    /// Bounded request bytes, wiped when the core's copy is dropped.
    pub body: Option<Zeroizing<Vec<u8>>>,
    /// Budget for both headers and body.
    pub timeout: Duration,
}

/// Response from the issued request. Preserve individual Set-Cookie fields
/// so the core can process rotation with its existing fences.
pub struct NativeHttpResponse {
    /// HTTP status of the originally requested URL, including redirects.
    pub status: u16,
    /// HTTP response headers. The adapter must keep duplicates.
    pub headers: HeaderMap,
    /// Response bytes, with a 16 MiB limit enforced by the platform and core.
    pub body: Zeroizing<Vec<u8>>,
}

impl NativeHttpResponse {
    /// Convert a foreign platform's individual header fields without folding
    /// duplicate cookies. Invalid or oversized replies fail before admission.
    ///
    /// # Errors
    /// Returns `Protocol` for invalid HTTP status, headers or body size.
    pub fn from_fields(
        status: u16,
        fields: impl IntoIterator<Item = (String, String)>,
        body: Zeroizing<Vec<u8>>,
    ) -> Result<Self> {
        if !(200..600).contains(&status) || body.len() > MAX_BODY_BYTES {
            return Err(Error::Protocol);
        }
        let mut headers = HeaderMap::new();
        for (name, value) in fields {
            let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| Error::Protocol)?;
            let value = HeaderValue::from_str(&value).map_err(|_| Error::Protocol)?;
            headers
                .try_append(name, value)
                .map_err(|_| Error::Protocol)?;
        }
        Ok(Self {
            status,
            headers,
            body,
        })
    }
}

/// Execute a native request inside the app's networking stack. The port owns
/// platform TLS and HTTP only. Redirect following and cookie storage must be
/// disabled. Dropping the returned future cancels platform work.
pub trait NativeHttpExecutor: Send + Sync {
    /// Issue the exact request and retain the original response status and
    /// headers. Return an error on timeout, cancellation or oversized data.
    fn execute(
        &self,
        request: NativeHttpRequest,
    ) -> Pin<Box<dyn Future<Output = Result<NativeHttpResponse>> + Send + '_>>;
}

#[derive(Clone)]
struct Port {
    origin: url::Origin,
    executor: Arc<dyn NativeHttpExecutor>,
}

#[derive(Clone)]
pub(crate) struct Client {
    default: reqwest::Client,
    port: Option<Port>,
}

pub(crate) struct RequestBuilder {
    default: reqwest::RequestBuilder,
    port: Option<Port>,
}

impl Client {
    pub(super) fn new() -> Result<Self> {
        // The arm64_32 Watch has no TLS stack (src/tls.rs is gated off there),
        // so it keeps reqwest's plain builder, as before the hybrid TLS change.
        #[cfg(not(all(target_os = "watchos", target_pointer_width = "32")))]
        let builder = crate::tls::client_builder();
        #[cfg(all(target_os = "watchos", target_pointer_width = "32"))]
        let builder = reqwest::Client::builder();
        let default = builder
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(TIMEOUT)
            .user_agent("OpenMatesSDK/0.1 (Rust)")
            .build()?;
        Ok(Self {
            default,
            port: None,
        })
    }

    pub(crate) fn set_port(&mut self, origin: url::Origin, executor: Arc<dyn NativeHttpExecutor>) {
        self.port = Some(Port { origin, executor });
    }

    /// Session restore resets the core client but retains the same platform
    /// port for the configured origin. Changing origins requires a new port.
    pub(crate) fn restore_port(&mut self, previous: &Self, origin: url::Origin) -> Result<()> {
        if let Some(port) = &previous.port {
            if port.origin != origin {
                return Err(Error::Forbidden);
            }
            self.port = Some(port.clone());
        }
        Ok(())
    }

    pub(crate) fn request(&self, method: Method, url: impl reqwest::IntoUrl) -> RequestBuilder {
        RequestBuilder {
            default: self.default.request(method, url),
            port: self.port.clone(),
        }
    }

    pub(crate) fn get(&self, url: impl reqwest::IntoUrl) -> RequestBuilder {
        self.request(Method::GET, url)
    }

    pub(crate) fn post(&self, url: impl reqwest::IntoUrl) -> RequestBuilder {
        self.request(Method::POST, url)
    }
}

impl RequestBuilder {
    pub(crate) fn header<K, V>(mut self, name: K, value: V) -> Self
    where
        HeaderName: TryFrom<K>,
        <HeaderName as TryFrom<K>>::Error: Into<http::Error>,
        HeaderValue: TryFrom<V>,
        <HeaderValue as TryFrom<V>>::Error: Into<http::Error>,
    {
        self.default = self.default.header(name, value);
        self
    }

    pub(crate) fn bearer_auth(mut self, token: impl std::fmt::Display) -> Self {
        self.default = self.default.bearer_auth(token);
        self
    }

    pub(crate) fn timeout(mut self, timeout: Duration) -> Self {
        self.default = self.default.timeout(timeout);
        self
    }

    pub(crate) fn body(mut self, body: impl Into<reqwest::Body>) -> Self {
        self.default = self.default.body(body);
        self
    }

    pub(crate) fn json(mut self, value: &(impl serde::Serialize + ?Sized)) -> Self {
        self.default = self.default.json(value);
        self
    }

    #[cfg(test)]
    pub(crate) fn build(self) -> reqwest::Result<reqwest::Request> {
        self.default.build()
    }

    pub(crate) fn build_split(self) -> (Client, reqwest::Result<reqwest::Request>) {
        let (default, request) = self.default.build_split();
        (
            Client {
                default,
                port: self.port,
            },
            request,
        )
    }

    pub(crate) fn from_parts(client: Client, request: reqwest::Request) -> Self {
        Self {
            default: reqwest::RequestBuilder::from_parts(client.default, request),
            port: client.port,
        }
    }

    pub(crate) async fn send(self) -> Result<reqwest::Response> {
        #[cfg(all(target_os = "ios", target_abi = "sim", feature = "apple-isolated-voice-test"))]
        let this = {
            use crate::platform::isolated_voice_ingress as ingress;
            let (client, request) = self.default.build_split();
            let mut request = request?;
            if let Some(value) = ingress::header(request.url()) {
                request.headers_mut().insert(ingress::HEADER, value);
            }
            Self {
                default: reqwest::RequestBuilder::from_parts(client, request),
                port: self.port,
            }
        };
        #[cfg(not(all(target_os = "ios", target_abi = "sim", feature = "apple-isolated-voice-test")))]
        let this = self;
        this.send_prepared().await
    }

    async fn send_prepared(self) -> Result<reqwest::Response> {
        let Some(port) = self.port else {
            return self.default.send().await.map_err(Error::from);
        };
        let request = self.default.build()?;
        if request.url().scheme() != "https" || request.url().origin() != port.origin {
            return Err(Error::Forbidden);
        }
        let body = request
            .body()
            .map(|body| {
                let bytes = body
                    .as_bytes()
                    .ok_or(Error::Invalid("This request requires streaming HTTP."))?;
                if bytes.len() > MAX_BODY_BYTES {
                    return Err(Error::Invalid("The HTTP body is too large."));
                }
                Ok(Zeroizing::new(bytes.to_vec()))
            })
            .transpose()?;
        let url = request.url().clone();
        let timeout = request.timeout().copied().unwrap_or(TIMEOUT);
        let reply = tokio::time::timeout(
            timeout,
            port.executor.execute(NativeHttpRequest {
                url: url.clone(),
                method: request.method().clone(),
                headers: request.headers().clone(),
                body,
                timeout,
            }),
        )
        .await
        .map_err(|_| Error::Offline)??;
        if !(200..600).contains(&reply.status) || reply.body.len() > MAX_BODY_BYTES {
            return Err(Error::Protocol);
        }
        let mut response = http::Response::builder().status(reply.status).url(url);
        *response.headers_mut().ok_or(Error::Protocol)? = reply.headers;
        let body = tungstenite::Bytes::from_owner(reply.body);
        let response = response.body(body).map_err(|_| Error::Protocol)?;
        Ok(response.into())
    }
}
