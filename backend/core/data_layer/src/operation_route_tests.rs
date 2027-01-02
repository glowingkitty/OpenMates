//! Literal large-body routes reach their handler (401 without a token), never the 500 of a failed `Path` extraction.

use axum::Router;
use sqlx::postgres::PgPoolOptions;
use tokio::net::{TcpListener, TcpStream};
use zeroize::Zeroizing;

/// Serves `router` on a local port and returns the status code of one unauthenticated POST.
async fn status_of(router: Router, path: &str) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind a local test port");
    let address = listener
        .local_addr()
        .expect("bound listener has an address");
    tokio::spawn(async move { axum::serve(listener, router).await });
    let stream = TcpStream::connect(address)
        .await
        .expect("connect to the test server");
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: test\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
    );
    let mut sent = 0;
    while sent < request.len() {
        stream.writable().await.expect("test socket writable");
        match stream.try_write(&request.as_bytes()[sent..]) {
            Ok(written) => sent += written,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => continue,
            Err(error) => panic!("write failed: {error}"),
        }
    }
    let mut reply = Vec::new();
    let mut buffer = [0_u8; 1024];
    loop {
        stream.readable().await.expect("test socket readable");
        match stream.try_read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                reply.extend_from_slice(&buffer[..read]);
                if reply.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => continue,
            Err(error) => panic!("read failed: {error}"),
        }
    }
    let text = String::from_utf8_lossy(&reply);
    text.split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .expect("HTTP status line")
}

fn lazy_pool() -> sqlx::PgPool {
    // Never connects: authorization fails before any query.
    PgPoolOptions::new()
        .connect_lazy("postgres://unused@127.0.0.1:1/unused")
        .expect("lazy pool")
}

fn token() -> Zeroizing<String> {
    Zeroizing::new("a".repeat(64))
}

#[tokio::test]
async fn literal_routes_reach_the_handler_before_authorization() {
    let cases = [
        (
            crate::chat_recovery_outputs::router(lazy_pool(), token()),
            "/internal/v1/chat-recovery-outputs/persist_output_message",
        ),
        (
            crate::chat_recovery_outputs::router(lazy_pool(), token()),
            "/internal/v1/chat-recovery-outputs/create_sealed_output",
        ),
        (
            crate::chat_recovery_outputs::router(lazy_pool(), token()),
            "/internal/v1/chat-recovery-outputs/mark_child_result_delivered",
        ),
        (
            crate::chat_recovery_jobs::router(lazy_pool(), token()),
            "/internal/v1/chat-recovery-jobs/persist_call_lifecycle",
        ),
        (
            crate::chat_recovery_jobs::router(lazy_pool(), token()),
            "/internal/v1/chat-recovery-jobs/lease_job",
        ),
        (
            crate::chat_queue_revision::router(lazy_pool(), token()),
            "/internal/v1/chat-queue-revision/revise_queued_message_ciphertext",
        ),
    ];
    for (router, path) in cases {
        assert_eq!(status_of(router, path).await, 401, "{path}");
    }
}
