//! Probe only: reports how the pinned Directus handles `directus_users` fields that are not
//! columns, so the Python callers that still send them can be judged. It asserts nothing
//! about the outcome and never fails on it.

use std::io::Write as _;

use hyper::Method;
use serde_json::{Value, json};

use crate::account_fixture::{cleanup, new_account};
use crate::support::Parity;

const PREFIX: &str = "unknownprobe";

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn probe_directus_unknown_user_fields() {
    let parity = Parity::connect().await;
    cleanup(&parity, PREFIX).await;
    for (case, patch) in [
        (
            "tfa-enabled-mixed",
            json!({"tfa_enabled": false, "last_opened": "probe"}),
        ),
        ("ui-font", json!({"ui_font": "x"})),
        ("encrypted-credits", json!({"encrypted_credits": "x"})),
        (
            "billing-day",
            json!({"subscription_billing_day_preference": 5}),
        ),
    ] {
        let account = new_account(&parity, PREFIX, case).await;
        let reply = parity
            .directus_admin(Method::PATCH, &format!("/users/{account}"), &patch)
            .await;
        let code = reply.body["errors"][0]["extensions"]["code"].clone();
        let message = reply.body["errors"][0]["message"].clone();
        let stored: Vec<Value> = parity
            .rows(&format!(
                "SELECT last_opened FROM directus_users WHERE id = '{account}'"
            ))
            .await;
        // libtest captures print! output of passing tests; a direct stderr write reaches the CI log.
        writeln!(
            std::io::stderr(),
            "PROBE {case}: status={} error_code={code} message={message} last_opened_row={stored:?}",
            reply.status
        )
        .expect("stderr is writable in the parity container");
    }
    cleanup(&parity, PREFIX).await;
}
