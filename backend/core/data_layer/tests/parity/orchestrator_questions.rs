//! The question writer on a real database: only the account's own stored yes, for exactly that
//! conversation, lets a question be written. New operation, so there is no Directus twin.

use serde_json::{Value, json};

use crate::support::Parity;

const TOKEN: &str = "OPENMATES_DATA_SUB_CHAT_ORCHESTRATION_TOKEN";
const ROUTE: &str = "/internal/v1/orchestrator-questions";
const AGREED: &str = "11111111-1111-4111-8111-111111111111";
const OTHER: &str = "22222222-2222-4222-8222-222222222222";

/// Two accounts that exist only for this test; a stored decision belongs to a real account.
const ACCOUNTS: &str = "(VALUES
    ('route-yes', '33333333-3333-4333-8333-333333333331'::uuid, 'granted'),
    ('route-no', '33333333-3333-4333-8333-333333333332'::uuid, 'declined')
) AS decided (name, account, state)";

/// Stores one decision per account, as migration 0116 keeps them.
async fn store_decisions(parity: &Parity) {
    parity
        .exec(&format!(
            "INSERT INTO public.directus_users (id) SELECT account FROM {ACCOUNTS};
             INSERT INTO public.orchestrator_consents
                 (id, user_id, hashed_user_id, orchestrator_chat_id, state, decided_at)
             SELECT gen_random_uuid(), account, encode(sha256(convert_to(name, 'UTF8')), 'hex'),
                    '{AGREED}', state, 1
             FROM {ACCOUNTS}"
        ))
        .await;
}

/// Removes the accounts; their decisions go with them.
async fn delete_decisions(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM public.directus_users WHERE id IN (SELECT account FROM {ACCOUNTS})"
        ))
        .await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's data layer and fixture database"]
async fn writes_questions_only_for_the_stored_yes_of_this_conversation() {
    let parity = Parity::connect().await;
    store_decisions(&parity).await;
    let mut seen = Vec::new();
    for (user, chat, enabled) in [
        ("route-yes", AGREED, true),
        ("route-yes", OTHER, true),
        ("route-yes", AGREED, false),
        ("route-no", AGREED, true),
        ("route-never-asked", AGREED, true),
    ] {
        let asked = json!({"enabled": enabled, "user_id": user, "chat_id": chat,
                           "route": {"sentence": "How large is the moon?"}});
        let reply = parity.rust(ROUTE, TOKEN, &asked).await;
        seen.push((reply.status, reply.body));
    }
    // A yes that is taken back counts for the very next sentence.
    parity
        .exec(
            "UPDATE public.orchestrator_consents SET state = 'declined'
             WHERE hashed_user_id = encode(sha256(convert_to('route-yes', 'UTF8')), 'hex')",
        )
        .await;
    let asked = json!({"enabled": true, "user_id": "route-yes", "chat_id": AGREED,
                       "route": {"sentence": "How large is the moon?"}});
    let withdrawn = parity.rust(ROUTE, TOKEN, &asked).await;
    delete_decisions(&parity).await;

    assert_eq!(seen[0].0, 200, "{}", seen[0].1);
    assert_eq!(
        seen[0].1["state"]["messages"][0]["content"],
        "How large is the moon?"
    );
    assert!(seen[0].1["questions"]["target"].is_object());
    let refused = |code: &str| (403, json!({"error": {"code": code}}));
    assert_eq!(seen[1], refused("no_consent"), "another conversation");
    assert_eq!(seen[2], refused("switched_off"));
    assert_eq!(seen[3], refused("no_consent"), "a stored no");
    assert_eq!(seen[4], refused("no_consent"), "never asked");
    let now: (u16, Value) = (withdrawn.status, withdrawn.body);
    assert_eq!(now, refused("no_consent"), "a withdrawn yes");
}
