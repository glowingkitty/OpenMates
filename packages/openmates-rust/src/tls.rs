//! Hybrid post-quantum TLS for every native shell of the client core (CLI,
//! TUI, Apple app). One rustls configuration over the `aws-lc-rs` crypto
//! provider: its first key-exchange group is X25519MLKEM768, so a handshake
//! with a server that offers it (Caddy/Go, Cloudflare, OpenSSL 3.5) is hybrid
//! and stays secret as long as either X25519 or ML-KEM-768 holds. Servers that
//! do not offer it still negotiate classical X25519, exactly as before.
//!
//! `ring` is not compiled into any target that has TLS, so no code path can
//! fall back to a classical-only provider (plan post-quantum, P0-1;
//! `docs/reports/post-quantum.md` D1). The web shell uses the browser's TLS
//! and the arm64_32 Apple Watch build has no TLS at all; both are unchanged.
use std::sync::{Arc, OnceLock};

use rustls::crypto::{CryptoProvider, aws_lc_rs};
use rustls::{ClientConfig, NamedGroup, RootCertStore};

/// The hybrid key-exchange group (IANA 0x11EC) every native client offers first.
pub const HYBRID_GROUP: NamedGroup = NamedGroup::X25519MLKEM768;

fn provider() -> Arc<CryptoProvider> {
    static PROVIDER: OnceLock<Arc<CryptoProvider>> = OnceLock::new();
    PROVIDER
        .get_or_init(|| Arc::new(aws_lc_rs::default_provider()))
        .clone()
}

/// Installs the aws-lc-rs provider as the process default, for libraries that
/// build their own rustls configuration from it. Idempotent; a provider some
/// host installed earlier is left in place (only aws-lc-rs is compiled in).
pub fn install_default_provider() {
    if CryptoProvider::get_default().is_none() {
        let _ = aws_lc_rs::default_provider().install_default();
    }
}

fn build(alpn: &[&[u8]]) -> ClientConfig {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let mut config = ClientConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .expect("aws-lc-rs supports the default TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    config.alpn_protocols = alpn.iter().map(|p| p.to_vec()).collect();
    config
}

/// Configuration for WebSocket and pre-established sockets (HTTP/1.1 upgrade,
/// no ALPN, the same as tokio-tungstenite's own default).
pub fn websocket_config() -> Arc<ClientConfig> {
    static CONFIG: OnceLock<Arc<ClientConfig>> = OnceLock::new();
    CONFIG.get_or_init(|| Arc::new(build(&[]))).clone()
}

/// Configuration for the HTTP client: ALPN h2 then http/1.1, the same order
/// reqwest offers with HTTP/2 enabled.
pub fn http_config() -> ClientConfig {
    build(&[b"h2", b"http/1.1"])
}

/// A reqwest builder that already carries [`http_config`]. Every native HTTP
/// client (core, CLI/TUI, tests) starts here: reqwest is compiled without its
/// own crypto provider, so a client built any other way would panic with
/// "No provider set" instead of silently negotiating classical-only TLS.
pub fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().use_preconfigured_tls(http_config())
}

#[cfg(test)]
#[path = "tls_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "tls_flow_bench_tests.rs"]
mod flow_bench_tests;
