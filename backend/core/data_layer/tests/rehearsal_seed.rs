//! Guards the order of the update rehearsal's synthetic seed.
//!
//! The installed release's storage guard triggers refuse new messages, embeds
//! and keys in a cold chat (`chat_graph_storage_transition`). A seed that
//! creates chats cold and then inserts their content fails the whole
//! rehearsal, so chats must be created hot and go cold only after every
//! guarded table is seeded.

const SEED: &str = include_str!("../rehearsal/seed_synthetic.sql");

/// Byte offset of the first seed insert into `table`.
fn insert_of(table: &str) -> usize {
    let needle = format!("pg_temp.seed('{table}'");
    SEED.find(&needle)
        .unwrap_or_else(|| panic!("seed has no insert into {table}"))
}

#[test]
fn chats_are_created_hot() {
    let start = insert_of("chats");
    let end = start + SEED[start..].find("));").expect("chats insert ends");
    let chats_insert = &SEED[start..end];
    assert!(
        !chats_insert.contains("cold"),
        "chats must be inserted hot; they go cold after their content exists"
    );
}

#[test]
fn chats_go_cold_after_all_guarded_content() {
    let cold = SEED
        .find("UPDATE chats SET storage_state = 'cold'")
        .expect("seed marks some chats cold");
    for table in ["messages", "embeds", "embed_keys"] {
        assert!(
            insert_of(table) < cold,
            "{table} must be seeded before chats go cold"
        );
    }
}
