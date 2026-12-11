//! Hybrid X25519MLKEM768 is the first key share of every native TLS config.
use super::*;
use std::sync::Arc;

#[test]
fn hybrid_group_is_offered_first() {
    let groups: Vec<NamedGroup> = provider().kx_groups.iter().map(|g| g.name()).collect();
    assert_eq!(groups.first(), Some(&HYBRID_GROUP), "groups: {groups:?}");
    assert!(
        groups.contains(&NamedGroup::X25519),
        "classical fallback for old servers"
    );
}

#[test]
fn configs_use_the_hybrid_provider() {
    for config in [websocket_config().as_ref().clone(), http_config()] {
        assert_eq!(config.crypto_provider().kx_groups[0].name(), HYBRID_GROUP);
    }
    assert!(websocket_config().alpn_protocols.is_empty());
    assert_eq!(
        http_config().alpn_protocols,
        vec![b"h2".to_vec(), b"http/1.1".to_vec()]
    );
}

#[test]
fn install_default_provider_is_idempotent() {
    install_default_provider();
    install_default_provider();
    let installed = CryptoProvider::get_default().expect("installed");
    assert_eq!(installed.kx_groups[0].name(), HYBRID_GROUP);
}

/// Walks a TLS 1.3 ClientHello record and returns its extensions as (type, body).
fn client_hello_extensions(record: &[u8]) -> Vec<(u16, Vec<u8>)> {
    let u16_at = |b: &[u8], i: usize| u16::from_be_bytes([b[i], b[i + 1]]) as usize;
    assert_eq!(record[0], 22, "handshake record");
    let hs = &record[5..];
    assert_eq!(hs[0], 1, "ClientHello");
    let mut i = 4 + 2 + 32; // handshake header, legacy_version, random
    i += 1 + hs[i] as usize; // session id
    i += 2 + u16_at(hs, i); // cipher suites
    i += 1 + hs[i] as usize; // compression methods
    let end = i + 2 + u16_at(hs, i);
    i += 2;
    let mut out = Vec::new();
    while i < end {
        let (kind, len) = (u16_at(hs, i) as u16, u16_at(hs, i + 2));
        out.push((kind, hs[i + 4..i + 4 + len].to_vec()));
        i += 4 + len;
    }
    out
}

#[test]
fn client_hello_sends_hybrid_key_share_first() {
    let name = rustls::pki_types::ServerName::try_from("api.openmates.org").expect("valid name");
    for config in [websocket_config(), Arc::new(http_config())] {
        let mut conn = rustls::ClientConnection::new(config, name.clone()).expect("client");
        let mut record = Vec::new();
        conn.write_tls(&mut record).expect("ClientHello");
        let ext = client_hello_extensions(&record);
        let body = |kind: u16| {
            ext.iter()
                .find(|(k, _)| *k == kind)
                .map(|(_, b)| b.clone())
                .expect("extension")
        };
        // supported_groups (0x000a): hybrid first, X25519 still offered.
        let groups = body(0x000a);
        assert_eq!(&groups[2..4], &0x11ECu16.to_be_bytes());
        assert!(groups[2..].chunks(2).any(|g| g == 0x001Du16.to_be_bytes()));
        // key_share (0x0033): the first share is X25519MLKEM768, 1184 + 32 bytes.
        let shares = body(0x0033);
        assert_eq!(&shares[2..4], &0x11ECu16.to_be_bytes());
        assert_eq!(u16::from_be_bytes([shares[4], shares[5]]), 1184 + 32);
    }
}

/// Live proof, run explicitly in isolated CI or E2B with `--ignored`: a full
/// handshake with the real OpenMates endpoints, using the exact config every
/// native shell uses, agrees on the hybrid group instead of falling back.
#[test]
#[ignore = "live network handshake; run explicitly in isolated CI/E2B"]
fn live_handshake_with_openmates_negotiates_the_hybrid_group() {
    use std::io::{Read, Write};
    for host in [
        "api.openmates.org",
        "app.openmates.org",
        "api.dev.openmates.org",
    ] {
        let name = rustls::pki_types::ServerName::try_from(host).expect("valid name");
        let conn = rustls::ClientConnection::new(Arc::new(http_config()), name).expect("client");
        let tcp = std::net::TcpStream::connect((host, 443)).expect("tcp connect");
        let mut tls = rustls::StreamOwned::new(conn, tcp);
        let request = format!("HEAD / HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
        tls.write_all(request.as_bytes())
            .expect("handshake and request");
        let mut first = [0u8; 1];
        // The response body is irrelevant; reading drives the handshake to completion.
        let _ = tls.read(&mut first);
        let group = tls
            .conn
            .negotiated_key_exchange_group()
            .expect("TLS 1.3 key exchange")
            .name();
        println!(
            "{host}: negotiated {group:?}, protocol {:?}",
            tls.conn.protocol_version()
        );
        assert_eq!(
            group, HYBRID_GROUP,
            "{host} did not negotiate the hybrid group"
        );
    }
}
