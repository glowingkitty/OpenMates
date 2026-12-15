//! Whole-handshake cost of the hybrid X25519MLKEM768 group against classical
//! X25519, measured as paired, interleaved in-memory TLS 1.3 handshakes
//! (client and server CPU, no network). The hybrid adds no round trip; its
//! larger key shares only add bytes. Run the `tls_flow_bench` test with
//! `--nocapture` and read the `PQ_TLS` line.
use rustls::crypto::{CryptoProvider, aws_lc_rs};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::{
    ClientConfig, ClientConnection, NamedGroup, RootCertStore, ServerConfig, ServerConnection,
};
use std::sync::Arc;
use std::time::{Duration, Instant};

const CERT: &[u8] = include_bytes!("../tests/fixtures/bench_tls_cert.der");
const KEY: &[u8] = include_bytes!("../tests/fixtures/bench_tls_key.der");
const PAIRS: usize = 12;
const BATCH: usize = 10;
const BUDGET: Duration = Duration::from_millis(50);

fn client(classical: bool) -> Arc<ClientConfig> {
    let mut provider: CryptoProvider = aws_lc_rs::default_provider();
    if classical {
        provider
            .kx_groups
            .retain(|group| group.name() == NamedGroup::X25519);
    }
    let mut roots = RootCertStore::empty();
    roots
        .add(CertificateDer::from(CERT.to_vec()))
        .expect("root");
    Arc::new(
        ClientConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
            .expect("versions")
            .with_root_certificates(roots)
            .with_no_client_auth(),
    )
}

fn server() -> Arc<ServerConfig> {
    Arc::new(
        ServerConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .expect("versions")
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from(CERT.to_vec())],
                PrivateKeyDer::try_from(KEY.to_vec()).expect("key"),
            )
            .expect("cert"),
    )
}

fn handshake(client: &Arc<ClientConfig>, server: &Arc<ServerConfig>) -> NamedGroup {
    let name = ServerName::try_from("localhost").expect("name");
    let mut c = ClientConnection::new(client.clone(), name).expect("client");
    let mut s = ServerConnection::new(server.clone()).expect("server");
    while c.is_handshaking() || s.is_handshaking() {
        let mut to_server = Vec::new();
        while c.wants_write() {
            c.write_tls(&mut to_server).expect("write");
        }
        let mut cursor = to_server.as_slice();
        while !cursor.is_empty() {
            s.read_tls(&mut cursor).expect("read");
            s.process_new_packets().expect("server packets");
        }
        let mut to_client = Vec::new();
        while s.wants_write() {
            s.write_tls(&mut to_client).expect("write");
        }
        let mut cursor = to_client.as_slice();
        while !cursor.is_empty() {
            c.read_tls(&mut cursor).expect("read");
            c.process_new_packets().expect("client packets");
        }
    }
    c.negotiated_key_exchange_group().expect("group").name()
}

fn median(values: &mut [Duration]) -> Duration {
    values.sort();
    values[values.len() / 2]
}

#[test]
fn tls_flow_bench_hybrid_handshake_adds_under_budget() {
    let (hybrid, classical, server) = (client(false), client(true), server());
    assert_eq!(handshake(&hybrid, &server), NamedGroup::X25519MLKEM768);
    assert_eq!(handshake(&classical, &server), NamedGroup::X25519);
    let run = |cfg: &Arc<ClientConfig>| {
        let start = Instant::now();
        for _ in 0..BATCH {
            handshake(cfg, &server);
        }
        start.elapsed() / BATCH as u32
    };
    let (mut before, mut after, mut delta) = (Vec::new(), Vec::new(), Vec::new());
    for pair in 0..PAIRS {
        let (b, a) = if pair % 2 == 0 {
            let b = run(&classical);
            (b, run(&hybrid))
        } else {
            let a = run(&hybrid);
            (run(&classical), a)
        };
        before.push(b);
        after.push(a);
        delta.push(a.saturating_sub(b));
    }
    let added = median(&mut delta);
    println!(
        "PQ_TLS pairs={PAIRS} x25519_median={:?} hybrid_median={:?} added_median={added:?} (client+server CPU, no network)",
        median(&mut before),
        median(&mut after)
    );
    assert!(added < BUDGET, "hybrid handshake adds {added:?}");
}
