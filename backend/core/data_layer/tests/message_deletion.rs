//! Deleting messages, the chat and the account one after another on the shipped schema.
//!
//! One deletion list holds both deleted chats and deleted messages. Each deleted
//! message has its own entry, each deleted chat has exactly one, and an entry for
//! a message never counts as the deletion of its chat.

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection};

mod scratch_database;
use scratch_database::{base, execute, fresh_database};

const CHAT: &str = "7a1c0000-0000-4000-8000-0000000d0001";
const OTHER: &str = "7a1c0000-0000-4000-8000-0000000d0002";

fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

struct Bench(PgConnection);

impl Bench {
    async fn new(name: &str, owner: &str) -> (Self, String) {
        let url = fresh_database(&base(), name).await;
        for chat in [CHAT, OTHER] {
            execute(
                &url,
                &format!(
                    "INSERT INTO chats (id, hashed_user_id, encrypted_chat_key, messages_v, title_v, metadata_v, created_at, updated_at)
                     VALUES ('{chat}', '{owner}', 'wrapped', 0, 0, 0, 1700000000, 1700000000);"
                ),
            )
            .await;
        }
        (
            Self(PgConnection::connect(&url).await.expect("connect")),
            url,
        )
    }

    async fn delete(&mut self, body: Value) -> Result<Value, String> {
        sqlx::query_scalar("SELECT public.openmates_jobs_invalidate_deletion($1::text::jsonb)")
            .bind(body.to_string())
            .fetch_one(&mut self.0)
            .await
            .map_err(|error| error.to_string())
    }

    async fn message(&mut self, owner: &str, chat: &str, message: &str) -> Result<Value, String> {
        self.delete(json!({"protocol_version": 1, "hashed_user_id": owner, "scope": "message",
                           "chat_id": chat, "message_id": message}))
            .await
    }

    async fn chat(&mut self, owner: &str, chat: &str) -> Result<Value, String> {
        self.delete(json!({"protocol_version": 1, "hashed_user_id": owner, "scope": "chat", "chat_id": chat}))
            .await
    }

    async fn count(&mut self, condition: &str) -> i64 {
        sqlx::query_scalar(&format!("SELECT count(*) FROM {condition}"))
        .fetch_one(&mut self.0)
        .await
        .expect("count")
    }

    /// How often other devices were told that this chat was deleted.
    async fn told_chat_deleted(&mut self, chat: &str) -> i64 {
        self.count(&format!(
            "chat_sync_changes WHERE chat_id = '{chat}' AND kinds & 32 <> 0"
        ))
        .await
    }
}

#[tokio::test]
async fn messages_the_chat_and_the_account_can_be_deleted_one_after_another() {
    let owner = hash("deleting account");
    let (mut bench, _) = Bench::new("om_message_deletion", &owner).await;

    // A second answer, and both messages withdrawn by a second edit of the question.
    for message in ["answer-1", "answer-2", "question-edit-1", "answer-edit-1"] {
        let reply = bench.message(&owner, CHAT, message).await.expect(message);
        assert_eq!(reply["hashed_message_id"], json!(hash(message)));
    }
    // The same answer again, as after a lost connection.
    bench.message(&owner, CHAT, "answer-2").await.expect("again");
    let messages = "chat_recovery_chat_deletion_fences WHERE scope = 'message'";
    assert_eq!(bench.count(messages).await, 4);
    assert_eq!(
        bench.told_chat_deleted(CHAT).await,
        0,
        "a deleted message is not a deleted chat"
    );

    let deleted = bench.chat(&owner, CHAT).await.expect("chat afterwards");
    assert_eq!(deleted["chat_deletion_fenced"], json!(true));
    bench.chat(&owner, CHAT).await.expect("chat again");
    assert_eq!(bench.told_chat_deleted(CHAT).await, 1);
    assert_eq!(bench.told_chat_deleted(OTHER).await, 0);

    // Account deletion: every chat first, then the account itself.
    bench
        .message(&owner, OTHER, "answer-1")
        .await
        .expect("other chat");
    bench.chat(&owner, OTHER).await.expect("other chat deleted");
    bench
        .delete(json!({"protocol_version": 1, "hashed_user_id": owner, "scope": "account"}))
        .await
        .expect("account");
}

#[tokio::test]
async fn the_list_stays_as_strict_as_before() {
    let owner = hash("strict account");
    let (mut bench, url) = Bench::new("om_message_deletion_strict", &owner).await;
    bench.message(&owner, CHAT, "answer-1").await.expect("own");
    let stranger = hash("stranger");
    assert!(bench.message(&stranger, CHAT, "answer-1").await.is_err());
    assert!(bench.chat(&stranger, CHAT).await.is_err());
    bench.chat(&owner, CHAT).await.expect("chat");

    // The change may run again on a list that is in use, and the rules stay.
    let change = include_str!("../migrations/0114_message_deletion_entries.sql");
    for _ in 0..2 {
        execute(&url, &format!("BEGIN; {change} COMMIT;")).await;
    }

    // Whatever id or older form a writer uses: one entry per account and chat,
    // and one per account, chat and message.
    let message = hash("answer-1");
    for (scope, hashed_message) in [
        ("'chat'", "NULL".to_owned()),
        ("NULL", "NULL".to_owned()),
        ("'message'", format!("'{message}'")),
    ] {
        let mut connection = PgConnection::connect(&url).await.expect("connect");
        let error = sqlx::raw_sql(&format!(
            "INSERT INTO chat_recovery_chat_deletion_fences (id, hashed_user_id, chat_id, scope, hashed_message_id)
             VALUES (gen_random_uuid(), '{owner}', '{CHAT}', {scope}, {hashed_message})"
        ))
        .execute(&mut connection)
        .await
        .expect_err("a second entry");
        assert!(error.to_string().contains("duplicate key"), "{error}");
    }
}
