//! Private E2B ingress for the isolated iPhone voice proof.
//! Only the exact TLS origin named by the simulator runner gets its transient
//! ingress token. This module is excluded from release and device builds.

#[cfg(all(
    target_os = "ios",
    target_abi = "sim",
    feature = "apple-isolated-voice-test"
))]
use tungstenite::http::HeaderValue;

#[cfg(all(
    target_os = "ios",
    target_abi = "sim",
    feature = "apple-isolated-voice-test"
))]
pub(crate) const HEADER: &str = "e2b-traffic-access-token";

fn matches_origin(url: &url::Url, expected_host: &str) -> bool {
    let Some((port, sandbox)) = expected_host
        .strip_suffix(".e2b.app")
        .and_then(|label| label.split_once('-'))
    else {
        return false;
    };
    (2..=5).contains(&port.len())
        && port.bytes().all(|c| c.is_ascii_digit())
        && (8..=40).contains(&sandbox.len())
        && sandbox
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && matches!(url.scheme(), "https" | "wss")
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str() == Some(expected_host)
}

/// Read a proof run's ingress credential only for its configured HTTPS/WSS origin.
#[cfg(all(
    target_os = "ios",
    target_abi = "sim",
    feature = "apple-isolated-voice-test"
))]
pub(crate) fn header(url: &url::Url) -> Option<HeaderValue> {
    let host = std::env::var("OPENMATES_SERVER_DOMAIN").ok()?;
    if !matches_origin(url, &host) {
        return None;
    }
    let token = std::env::var("OPENMATES_ISOLATED_VOICE_TRAFFIC_TOKEN").ok()?;
    let mut value = HeaderValue::from_str(&token).ok()?;
    value.set_sensitive(true);
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ingress_requires_the_exact_sandbox_tls_origin() {
        let host = "8000-case01abcdef.e2b.app";
        for raw in [
            "https://8000-case01abcdef.e2b.app/v1/health/liveness",
            "wss://8000-case01abcdef.e2b.app/v1/voice-call",
        ] {
            assert!(matches_origin(&url::Url::parse(raw).unwrap(), host));
        }
        for raw in [
            "http://8000-case01abcdef.e2b.app",
            "https://8000-case01abcdef.e2b.app:8443",
            "https://8000-case01abcdef.e2b.app.example.org",
            "https://8000-case02abcdef.e2b.app",
            "https://8000-case01abcdef.e2b.app@api.openmates.org",
            "https://someone@8000-case01abcdef.e2b.app",
            "https://api.dev.openmates.org",
        ] {
            assert!(!matches_origin(&url::Url::parse(raw).unwrap(), host));
        }
    }
}
