//! Thin HTTP execution adapter. Protocol/auth decisions remain in Client.
use crate::error::Result;

#[cfg(not(target_arch = "wasm32"))]
#[path = "native_http.rs"]
mod native;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) use native::{Client, RequestBuilder};
#[cfg(not(target_arch = "wasm32"))]
pub use native::{NativeHttpExecutor, NativeHttpRequest, NativeHttpResponse};
#[cfg(not(target_arch = "wasm32"))]
pub(crate) type Response = reqwest::Response;
#[cfg(target_arch = "wasm32")]
#[path = "browser_http.rs"]
mod browser;
#[cfg(target_arch = "wasm32")]
pub(crate) use browser::{Client, RequestBuilder, Response};

pub(crate) fn client() -> Result<Client> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        Client::new()
    }
    #[cfg(target_arch = "wasm32")]
    {
        Ok(Client)
    }
}

pub(crate) fn browser_credentials(request: RequestBuilder, include: bool) -> RequestBuilder {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let _ = include;
        request
    }
    #[cfg(target_arch = "wasm32")]
    {
        request.credentials(include)
    }
}
