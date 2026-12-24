//! Voice turn split: payload equals the socket path's, validation and refusals.
use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message as Frame;

const OWNER: &str = "11111111-1111-4111-8111-111111111111";
const CHAT: &str = "22222222-2222-4222-8222-222222222222";
const TURN: &str = "33333333-3333-4333-8333-333333333333";

fn client(api: &str) -> Client {
    let mut session = crate::client::sdk_boundary_tests::session();
    session.api_url = api.into();
    session.master_key = zeroize::Zeroizing::new([7; 32]);
    let mut c = Client::new(api, Some(session)).unwrap();
    c.user = json!({"id": OWNER});
    c
}

fn options() -> SendOptions {
    let mut o = SendOptions::default();
    o.voice_call = Some(VoiceCallTurn {
        call_id: "call-1".into(),
        turn_id: TURN.into(),
        heard_boundary: None,
    });
    o
}

fn result(request_id: &str, turn: &str, success: bool) -> Value {
    json!({"success": success, "unchanged": false, "request_id": request_id, "turn_id": turn,
        "receipt_id": "synthetic-receipt", "privacy_generation": 1,
        "project_candidates": [], "personal_memories": {"memories": []}})
}

/// Drop per-call random/time fields and ciphertexts so shapes compare.
fn normalize(v: &mut Value) {
    match v {
        Value::Object(map) => {
            map.remove("created_at");
            map.remove("updated_at");
            for (k, x) in map.iter_mut() {
                if k.starts_with("encrypted_") && x.is_string() {
                    *x = json!("<enc>");
                } else {
                    normalize(x);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(normalize),
        _ => {}
    }
}

fn keys() -> (crypto::Key, String) {
    let key = crypto::random_key();
    let wrapped = crypto::server_fields::encrypt_bytes(key.as_ref(), &[7; 32], &[]).unwrap();
    (key, wrapped)
}

/// The admit payload one real socket-path preparation sends to a synthetic peer.
async fn socket_admit(key: &crypto::Key, wrapped: &str, input: &str) -> Value {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let peer = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
        let mut admitted = None;
        while let Some(raw) = ws.next().await {
            let raw = raw.unwrap();
            if matches!(raw, Frame::Close(_)) {
                return admitted.expect("admission");
            }
            let event: Value = serde_json::from_str(&raw.into_text().unwrap()).unwrap();
            match event["type"].as_str().unwrap() {
                "set_active_chat" => {}
                "personal_send_context_snapshot" => {
                    let rid = event["payload"]["request_id"].as_str().unwrap().to_owned();
                    let reply = json!({"type": "personal_send_context_snapshot_result", "payload": result(&rid, TURN, true)});
                    ws.send(Frame::Text(reply.to_string().into()))
                        .await
                        .unwrap();
                }
                "chat_turn_admit" => admitted = Some(event["payload"].clone()),
                other => panic!("unexpected frame {other}"),
            }
        }
        panic!("missing close")
    });
    let (inner, _) = tokio_tungstenite::connect_async(format!("ws://{address}"))
        .await
        .unwrap();
    let mut socket = transport::test_socket(inner);
    let mut c = client("http://127.0.0.1:1");
    let chat = Chat {
        id: CHAT.into(),
        ..Default::default()
    };
    let (tx, _rx) = mpsc::channel(16);
    let scope = AsyncCryptoScope::begin(&c).unwrap();
    let generation = c.generation;
    c.prepare_turn_on_socket(
        &mut socket,
        CHAT,
        TURN,
        TURN,
        input,
        key,
        wrapped,
        0,
        true,
        &[],
        &chat,
        &tx,
        &CancellationToken::new(),
        generation,
        None,
        &options(),
        &scope,
    )
    .await
    .unwrap();
    let _ = socket.close(None).await;
    crate::platform::time::timeout(Duration::from_secs(3), peer)
        .await
        .unwrap()
        .unwrap()
}

async fn prepared(c: &Client) -> PreparedVoiceTurn {
    let (rid, frame) = c.voice_turn_snapshot_frame(CHAT, TURN);
    assert_eq!(frame["purpose"], "send");
    assert_eq!(frame["turn_id"], TURN);
    c.prepare_voice_turn(CHAT, TURN, &rid, result(&rid, TURN, true))
        .await
        .unwrap()
}

#[tokio::test]
async fn negotiated_project_context_is_deferred_to_the_same_encrypted_turn() {
    let (key, wrapped) = keys();
    let mut c = client("http://127.0.0.1:1");
    // The local chat row can be missing the server's active Focus.
    c.chats
        .insert(CHAT.to_owned(), json!({"chat_id":CHAT,"title_v":1}));
    let mut prepared = prepared(&c).await;
    prepared.defer_project_context = true;
    let transcript = "Create a menu for dinner";
    let committed = c
        .commit_voice_turn(
            prepared,
            transcript,
            None,
            &key,
            &wrapped,
            1,
            false,
            &[],
            &options(),
        )
        .await
        .unwrap();

    let request = &committed.admit["inference_request"];
    assert_eq!(request["message"]["content"], transcript);
    assert_eq!(request["client_context_pending"], true);
    assert!(request.get("project_context_documents").is_none());
    let project = committed.project_context.unwrap();
    let routing = project.routing_frame();
    assert_eq!(routing["request_id"], request["client_context_request_id"]);
    assert_eq!(routing["chat_id"], CHAT);
    assert_eq!(routing["turn_id"], TURN);
    assert_eq!(routing["message_id"], TURN);
    assert_eq!(routing["context"], json!({}));
    c.user["id"] = json!("08dcd052-4a46-4904-a103-0f8225127040");
    assert!(matches!(
        c.voice_turn_project_details(project).await,
        Err(Error::Cancelled)
    ));
}

#[tokio::test]
async fn commit_builds_same_admit_payload_as_socket_path() {
    let (key, wrapped) = keys();
    let mut expected = socket_admit(&key, &wrapped, "hello there").await;
    let mut c = client("http://127.0.0.1:1");
    let turn = prepared(&c).await;
    let committed = c
        .commit_voice_turn(
            turn,
            "hello there",
            None,
            &key,
            &wrapped,
            0,
            true,
            &[],
            &options(),
        )
        .await
        .unwrap();
    let mut actual = (*committed.admit).clone();
    assert!(committed.wait_ai);
    assert_eq!(*committed.user_message, actual["encrypted_user_message"]);
    assert_eq!(
        actual["inference_request"]["message"]["voice_turn_id"],
        TURN
    );
    assert_eq!(actual["message_id"], TURN);
    normalize(&mut expected);
    normalize(&mut actual);
    assert_eq!(actual, expected);
}

#[tokio::test]
async fn snapshot_validation_rejects_wrong_turn_and_failure() {
    let c = client("http://127.0.0.1:1");
    let (rid, _) = c.voice_turn_snapshot_frame(CHAT, TURN);
    let other = "99999999-9999-4999-8999-999999999999";
    assert!(matches!(
        c.prepare_voice_turn(CHAT, TURN, &rid, result(&rid, other, true))
            .await,
        Err(Error::Protocol)
    ));
    assert!(matches!(
        c.prepare_voice_turn(CHAT, TURN, &rid, result(&rid, TURN, false))
            .await,
        Err(Error::Protocol)
    ));
    assert!(matches!(
        c.prepare_voice_turn(CHAT, TURN, "another-request", result(&rid, TURN, true))
            .await,
        Err(Error::Protocol)
    ));
}

#[tokio::test]
async fn commit_refuses_project_and_missing_voice_fields() {
    let (key, wrapped) = keys();
    let mut c = client("http://127.0.0.1:1");
    let mut with_project = options();
    with_project.project_id = Some("project".into());
    let turn = prepared(&c).await;
    assert!(matches!(
        c.commit_voice_turn(
            turn,
            "hi",
            None,
            &key,
            &wrapped,
            0,
            true,
            &[],
            &with_project
        )
        .await,
        Err(Error::Invalid(_))
    ));
    let turn = prepared(&c).await;
    assert!(matches!(
        c.commit_voice_turn(
            turn,
            "hi",
            None,
            &key,
            &wrapped,
            0,
            true,
            &[],
            &SendOptions::default()
        )
        .await,
        Err(Error::Invalid(_))
    ));
}

#[tokio::test]
async fn commit_from_state_refuses_unknown_or_keyless_chat_instead_of_minting_a_key() {
    let mut c = client("http://127.0.0.1:1");
    let turn = prepared(&c).await;
    assert!(matches!(
        c.commit_voice_turn_from_state(turn, "hi", None, &options())
            .await,
        Err(Error::Unavailable {
            code: "voice_turn_chat_unknown",
            ..
        })
    ));
    c.chats.insert(
        CHAT.into(),
        json!({"id": CHAT, "encrypted_draft_md": "synthetic"}),
    );
    let turn = prepared(&c).await;
    assert!(matches!(
        c.commit_voice_turn_from_state(turn, "hi", None, &options())
            .await,
        Err(Error::Unavailable {
            code: "voice_turn_chat_unknown",
            ..
        })
    ));
}

#[tokio::test]
async fn prepare_refuses_team_chat() {
    let mut c = client("http://127.0.0.1:1");
    c.session.as_mut().unwrap().active_team_id = Some("team-1".into());
    let (rid, _) = c.voice_turn_snapshot_frame(CHAT, TURN);
    assert!(matches!(
        c.prepare_voice_turn(CHAT, TURN, &rid, result(&rid, TURN, true))
            .await,
        Err(Error::Invalid(_))
    ));
}

#[tokio::test]
async fn dropping_prepared_turn_emits_nothing() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let c = client(&format!("http://{}", listener.local_addr().unwrap()));
    drop(prepared(&c).await);
    let accepted =
        crate::platform::time::timeout(Duration::from_millis(200), listener.accept()).await;
    assert!(accepted.is_err(), "discard must open no connection");
}

#[tokio::test]
async fn commit_from_state_refuses_a_chat_with_messages_but_no_history() {
    let (_, wrapped) = keys();
    let mut c = client("http://127.0.0.1:1");
    c.chats.insert(
        CHAT.into(),
        json!({"id": CHAT, "encrypted_chat_key": wrapped, "messages_v": 2}),
    );
    let turn = prepared(&c).await;
    assert!(matches!(
        c.commit_voice_turn_from_state(turn, "hi", None, &options())
            .await,
        Err(Error::Unavailable {
            code: "voice_turn_history_missing",
            ..
        })
    ));
}

#[tokio::test]
async fn commit_records_its_user_row_once_in_history() {
    let (key, wrapped) = keys();
    let mut c = client("http://127.0.0.1:1");
    let turn = prepared(&c).await;
    let committed = c
        .commit_voice_turn(
            turn,
            "hello there",
            None,
            &key,
            &wrapped,
            0,
            true,
            &[],
            &options(),
        )
        .await
        .unwrap();
    let rows = &c.history[CHAT];
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["message_id"], TURN);
    assert_eq!(rows[0]["role"], "user");
    assert_eq!(
        rows[0]["encrypted_content"],
        committed.user_message["encrypted_content"]
    );
    let again: Value = (*committed.user_message).clone();
    c.remember_voice_user_row(CHAT, TURN, &again);
    assert_eq!(
        c.history[CHAT].len(),
        1,
        "a known message id is not stored twice"
    );
}

#[test]
fn a_call_chat_without_a_title_asks_for_its_title_like_the_web_sender() {
    // The call bootstrap stores the chat (title_v 0) before the first turn, so
    // the turn is not a new chat but the chat still has no title.
    let (_, wrapped) = keys();
    let mut c = client("http://127.0.0.1:1");
    let row = |title_v: u64| json!({"id": CHAT, "encrypted_chat_key": wrapped, "title_v": title_v});
    c.chats.insert(CHAT.into(), row(0));
    assert!(!c.turn_chat_has_title(CHAT, false));
    assert!(!c.turn_chat_has_title(CHAT, true));
    c.chats.insert(CHAT.into(), row(1));
    assert!(c.turn_chat_has_title(CHAT, false));
    c.chats.remove(CHAT);
    assert!(
        c.turn_chat_has_title(CHAT, false),
        "an unknown row keeps the existing-chat meaning"
    );
}

#[tokio::test]
async fn a_follow_up_carries_the_present_title_and_its_version() {
    let (key, wrapped) = keys();
    let title = crypto::encrypt_combined("Mum's birthday", &key).unwrap();
    let foreign = crypto::encrypt_combined("Other chat", &[9; 32]).unwrap();
    for (row, name, version) in [
        (
            json!({"title_v": 4, "encrypted_title": title}),
            json!("Mum's birthday"),
            json!(4),
        ),
        // Not readable here: the message still goes out, with the version alone.
        (
            json!({"title_v": 4, "encrypted_title": foreign}),
            Value::Null,
            json!(4),
        ),
        // No title yet: nothing to keep, the server writes the first one.
        (json!({"title_v": 0}), Value::Null, Value::Null),
    ] {
        let mut c = client("http://127.0.0.1:1");
        let mut row = row;
        row["id"] = json!(CHAT);
        row["encrypted_chat_key"] = json!(wrapped);
        c.chats.insert(CHAT.into(), row);
        let mut turn = prepared(&c).await;
        // The Project context of a saved chat would need the network.
        turn.defer_project_context = true;
        let committed = c
            .commit_voice_turn(
                turn,
                "train tickets",
                None,
                &key,
                &wrapped,
                0,
                false,
                &[],
                &options(),
            )
            .await
            .unwrap();
        let message = &committed.admit["inference_request"]["message"];
        assert_eq!(message["current_chat_title"], name);
        assert_eq!(message["current_chat_title_v"], version);
    }
}

#[tokio::test]
async fn commit_keeps_the_page_row_time_on_the_admitted_message() {
    // The page shows its optimistic row with the transcript's time; the
    // canonical row must carry the same time or reload sees two histories.
    let (key, wrapped) = keys();
    let mut c = client("http://127.0.0.1:1");
    let turn = prepared(&c).await;
    let committed = c
        .commit_voice_turn(
            turn,
            "hello there",
            Some(1_700_000_123),
            &key,
            &wrapped,
            0,
            true,
            &[],
            &options(),
        )
        .await
        .unwrap();
    assert_eq!(committed.user_message["created_at"], 1_700_000_123);
    assert_eq!(
        committed.admit["inference_request"]["message"]["created_at"],
        1_700_000_123
    );
}

/// Serves one fixed JSON reply per accepted connection, in order.
async fn serve(replies: Vec<Value>) -> (String, tokio::task::JoinHandle<()>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        for body in replies {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0u8; 16384];
            let mut seen = 0;
            while !buffer[..seen].windows(4).any(|w| w == b"\r\n\r\n") {
                seen += socket.read(&mut buffer[seen..]).await.unwrap();
            }
            let body = body.to_string();
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(head.as_bytes()).await.unwrap();
            socket.write_all(body.as_bytes()).await.unwrap();
        }
    });
    (api, task)
}

#[tokio::test]
async fn commit_from_state_readmits_a_call_chat_dropped_by_navigation() {
    // TASK-5052: after the user opened another chat, the client no longer
    // held the call chat's row. The turn re-admits it from the server's own
    // row (stored key wrapper) instead of failing with voice_turn_chat_unknown.
    let (_, wrapped) = keys();
    let row = json!({"id": CHAT, "user_id": OWNER, "messages_v": 0, "encrypted_chat_key": wrapped});
    let (api, server) = serve(vec![
        json!({"chats": [row]}),
        json!({"chat_id": CHAT, "messages": [], "has_more_before": false, "payload_bytes": 0}),
    ])
    .await;
    let mut c = client(&api);
    let other = "44444444-4444-4444-8444-444444444444";
    c.active_chat = Some(other.into());
    assert!(!c.chats.contains_key(CHAT));
    let turn = prepared(&c).await;
    let outcome = c
        .commit_voice_turn_from_state(turn, "hello again", None, &options())
        .await;
    assert!(
        !matches!(
            outcome,
            Err(Error::Unavailable {
                code: "voice_turn_chat_unknown",
                ..
            })
        ),
        "the dropped call chat must be re-admitted"
    );
    assert_eq!(
        c.chats[CHAT]["encrypted_chat_key"],
        json!(wrapped),
        "the stored wrapper is reused"
    );
    assert_eq!(
        c.active_chat.as_deref(),
        Some(other),
        "the chat the user reads stays active"
    );
    server.await.unwrap();
}
