//! Inline Project context: payload fitting, the shared details trimming and the
//! post-admission ack handling against a scripted peer socket.
use super::plaintext::Plain;
use super::send_inline_context::*;
use super::sync_capability::AsyncCryptoScope;
use super::transport;
use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message as Frame;

const CHAT: &str = "22222222-2222-4222-8222-222222222222";
const TURN: &str = "33333333-3333-4333-8333-333333333333";
const MESSAGE: &str = "44444444-4444-4444-8444-444444444444";
const REQUEST: &str = "55555555-5555-4555-8555-555555555555";

fn client() -> Client {
    let mut session = crate::client::sdk_boundary_tests::session();
    session.api_url = "http://127.0.0.1:1".into();
    session.master_key = zeroize::Zeroizing::new([7; 32]);
    let mut c = Client::new("http://127.0.0.1:1", Some(session)).unwrap();
    c.user = json!({"id": "11111111-1111-4111-8111-111111111111"});
    c
}

fn details() -> Plain<Value> {
    Plain::new(
        json!({"files": ["a.md"], "active_focus_id": "f", "project_memory_catalog": [{"id": "m", "title": "t", "extra": 1}]}),
    )
}

#[test]
fn trimming_drops_focus_id_and_renames_the_catalogue() {
    let mut context = details();
    trim_details_context(&mut context).unwrap();
    assert!(context.get("active_focus_id").is_none());
    assert!(context.get("project_memory_catalog").is_none());
    assert_eq!(context["memory_catalog"][0]["id"], "m");
    assert!(context["memory_catalog"][0].get("extra").is_none());
}

#[test]
fn inline_context_carries_empty_routing_and_details() {
    let mut payload = Plain::new(json!({"chat_id": CHAT}));
    let inline = attach_within_limit(&mut payload, details(), MAX_INLINE_ADMIT_BYTES).unwrap();
    assert_eq!(payload["inline_context"]["routing"], json!({}));
    assert_eq!(payload["inline_context"]["details"]["files"][0], "a.md");
    assert_eq!(*inline.routing, json!({}));
}

#[test]
fn oversize_admit_payload_is_sent_without_inline_context() {
    let mut payload =
        Plain::new(json!({"chat_id": CHAT, "message_history": "x".repeat(MAX_INLINE_ADMIT_BYTES)}));
    assert!(attach_within_limit(&mut payload, details(), MAX_INLINE_ADMIT_BYTES).is_none());
    assert!(payload.get("inline_context").is_none());
}

fn ack(phase: &str, status: &str) -> Frame {
    Frame::Text(
        json!({"type": "chat_turn_context_ack", "payload": {
        "chat_id": CHAT, "turn_id": TURN, "message_id": MESSAGE, "request_id": REQUEST,
        "phase": phase, "status": status}})
        .to_string()
        .into(),
    )
}

/// Run `settle_inline_phases` against a peer that answers with `acks`; returns
/// the `chat_turn_context_ready` frames the client sent.
async fn settle(acks: Vec<Frame>) -> Vec<Value> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let peer = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        for frame in acks {
            ws.send(frame).await.unwrap();
        }
        let mut seen = vec![];
        while let Some(Ok(raw)) = ws.next().await {
            if let Frame::Text(text) = raw {
                seen.push(serde_json::from_str::<Value>(&text).unwrap());
            }
        }
        seen
    });
    let (inner, _) = tokio_tungstenite::connect_async(format!("ws://{address}"))
        .await
        .unwrap();
    let mut socket = transport::test_socket(inner);
    let mut client = client();
    let scope = AsyncCryptoScope::begin(&client).unwrap();
    let inline = InlineContext {
        routing: Plain::new(json!({})),
        details: Plain::new(json!({"files": ["a.md"]})),
    };
    let identity = json!({"chat_id": CHAT, "turn_id": TURN, "message_id": MESSAGE, "request_id": REQUEST, "team_id": null});
    client
        .settle_inline_phases(
            &mut socket,
            &identity,
            &inline,
            &scope,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    let _ = socket.close(None).await;
    crate::platform::time::timeout(Duration::from_secs(3), peer)
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn accepted_and_duplicate_acks_send_no_context_frame() {
    assert!(settle(vec![
        ack("routing", "accepted"),
        ack("details", "duplicate")
    ])
    .await
    .is_empty());
}

#[tokio::test]
async fn not_applied_details_is_sent_as_a_normal_context_frame() {
    let frames = settle(vec![
        ack("routing", "accepted"),
        ack("details", "not_applied"),
    ])
    .await;
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0]["type"], "chat_turn_context_ready");
    assert_eq!(frames[0]["payload"]["phase"], "details");
    assert_eq!(frames[0]["payload"]["context"]["files"][0], "a.md");
    assert_eq!(frames[0]["payload"]["request_id"], REQUEST);
}

#[tokio::test]
async fn not_applied_routing_is_sent_with_empty_context() {
    let frames = settle(vec![
        ack("routing", "not_applied"),
        ack("details", "accepted"),
    ])
    .await;
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0]["payload"]["phase"], "routing");
    assert_eq!(frames[0]["payload"]["context"], json!({}));
}

#[tokio::test]
async fn rejected_ack_ends_delivery_without_more_frames() {
    assert!(settle(vec![ack("routing", "rejected")]).await.is_empty());
}

#[tokio::test]
async fn capability_absent_means_no_inline_context() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let peer = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        ws.send(Frame::Text(json!({"type": "server_capabilities", "payload": {"capabilities": ["chat_turn_project_activation_v1"]}}).to_string().into())).await.unwrap();
        while ws.next().await.is_some() {}
    });
    let (inner, _) = tokio_tungstenite::connect_async(format!("ws://{address}"))
        .await
        .unwrap();
    let mut socket = transport::test_socket(inner);
    // Receiving any other frame parks the capabilities frame in the pending queue.
    let _ = crate::platform::time::timeout(
        Duration::from_millis(300),
        transport::wait(&mut socket, "never", "", ""),
    )
    .await;
    let mut client = client();
    let scope = AsyncCryptoScope::begin(&client).unwrap();
    let mut payload = Plain::new(json!({"inference_request": {
        "explicit_project_activation": {"project_id": "p", "focus_id": "f"}
    }}));
    let inline = client
        .attach_inline_project_context(
            &socket,
            CHAT,
            "text",
            &mut payload,
            &scope,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
    assert!(inline.is_none() && payload.get("inline_context").is_none());
    let _ = socket.close(None).await;
    peer.abort();
}
