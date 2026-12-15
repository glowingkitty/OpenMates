//! Pairing v3 offer at initiate: sent to current servers, dropped for older ones.
use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// One response per request: (status, JSON body). Returns the raw requests.
async fn serve(responses: Vec<(u16, Value)>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let api = format!("http://{}", listener.local_addr().expect("addr"));
    let handle = tokio::spawn(async move {
        let mut requests = vec![];
        for (status, body) in responses {
            let (mut socket, _) = listener.accept().await.expect("accept");
            let mut buf = Vec::new();
            loop {
                let mut bytes = [0; 8192];
                let n = socket.read(&mut bytes).await.expect("read");
                assert!(n > 0);
                buf.extend_from_slice(&bytes[..n]);
                if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..end]).to_ascii_lowercase();
                    let size = head
                        .lines()
                        .find_map(|l| {
                            l.strip_prefix("content-length:")
                                .and_then(|n| n.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if buf.len() >= end + 4 + size {
                        break;
                    }
                }
            }
            requests.push(String::from_utf8(buf).expect("utf8"));
            let body = body.to_string();
            let reason = if status == 200 {
                "OK"
            } else {
                "Unprocessable Entity"
            };
            socket
                .write_all(format!("HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes())
                .await
                .expect("write");
        }
        requests
    });
    (api, handle)
}

fn initiated() -> Value {
    json!({"protocol_version":2,"token":"ABCD1234","expires_at": now_ms() / 1000 + 600})
}

fn body(request: &str) -> Value {
    serde_json::from_str(request.split("\r\n\r\n").nth(1).expect("body")).expect("json")
}

#[tokio::test]
async fn current_server_receives_the_x_wing_offer() {
    let (api, server) = serve(vec![(200, initiated())]).await;
    let mut client = Client::new(&api, None).expect("client");
    client.begin_pair().await.expect("begin");
    let requests = server.await.expect("server");
    assert_eq!(requests.len(), 1);
    let offer = body(&requests[0])["receiver_pq_public_key"]
        .as_str()
        .expect("offer")
        .len();
    assert_eq!(offer, 1622, "base64url of the 1216-byte X-Wing key");
    assert!(client.pair.as_ref().expect("state").pq_offer.is_some());
}

#[tokio::test]
async fn older_server_refusing_the_offer_pairs_as_v2() {
    let (api, server) = serve(vec![
        (422, json!({"detail":"extra field"})),
        (200, initiated()),
    ])
    .await;
    let mut client = Client::new(&api, None).expect("client");
    client.begin_pair().await.expect("begin falls back to v2");
    let requests = server.await.expect("server");
    assert_eq!(requests.len(), 2);
    assert!(body(&requests[0]).get("receiver_pq_public_key").is_some());
    assert!(body(&requests[1]).get("receiver_pq_public_key").is_none());
    assert!(client.pair.as_ref().expect("state").pq_offer.is_none());
}
