//! Both steps against a stand-in of the booking, which writes down every request in order.
//!
//! `data/wire.json` is what the API sends and gets; `backend/tests/test_chat_timeline.py` proves
//! the other side with the same file.

use std::sync::{Arc, Mutex};

use axum::{
    Router,
    body::Bytes,
    extract::State,
    http::{StatusCode, Uri},
    response::{IntoResponse, Response},
};
use openmates_timeline_service::{
    cards::{self, Cards, OpenCalls},
    model::Model,
    money::Money,
    pace::Pace,
    written::WrittenPictures,
};
use serde_json::{Value, json};
use zeroize::Zeroizing;

const ACCOUNT: &str = "bbbbbbbb-0000-4000-8000-000000000001";
const OTHER_ACCOUNT: &str = "bbbbbbbb-0000-4000-8000-000000000002";
const CHAT: &str = "aaaaaaaa-0000-4000-8000-000000000001";
const ANSWER: &str = "dddddddd-0000-4000-8000-000000000001";
const TOKEN: &str = "service-token-service-token-service-token";

const RESERVE: &str = "/internal/v1/timeline-cards/reserve";
const SETTLE: &str = "/internal/v1/timeline-cards/settle";
const RESERVE_CREDIT: &str = "/internal/v1/timeline-credit/reserve";
const SETTLE_CREDIT: &str = "/internal/v1/timeline-credit/settle";

/// What the booking answers; each test changes one thing.
#[derive(Clone)]
struct World {
    limits: (u16, Value),
    credit: (u16, bool),
    /// Like the real booking: a second request for the same entry is refused while one is open.
    one_at_a_time: bool,
}

impl Default for World {
    fn default() -> Self {
        Self {
            limits: (200, json!({"admitted": true, "attempt": 1, "left": 19})),
            credit: (200, true),
            one_at_a_time: false,
        }
    }
}

type Seen = Arc<Mutex<Vec<(String, Value)>>>;

async fn stand_in(State((world, seen)): State<(World, Seen)>, uri: Uri, body: Bytes) -> Response {
    let path = uri.path().to_owned();
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let earlier = {
        let mut seen = seen.lock().expect("lock");
        let earlier = seen
            .iter()
            .filter(|(p, b)| *p == path && b["entry_id"] == body["entry_id"])
            .count();
        seen.push((path.clone(), body));
        earlier
    };
    let (status, answer) = match path.as_str() {
        RESERVE if world.one_at_a_time && earlier > 0 => (
            200,
            json!({"admitted": false, "reason": "running", "left": 19}),
        ),
        RESERVE => world.limits,
        SETTLE => (200, json!({"left": 18})),
        RESERVE_CREDIT => (
            world.credit.0,
            json!({"data": {"admitted": world.credit.1}}),
        ),
        SETTLE_CREDIT => (200, json!({"data": {}})),
        other => panic!("unexpected request to {other}"),
    };
    (
        StatusCode::from_u16(status).expect("status"),
        axum::Json(answer),
    )
        .into_response()
}

async fn serve(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("a free port");
    let address = format!("http://{}", listener.local_addr().expect("address"));
    tokio::spawn(async move { axum::serve(listener, app).await });
    address
}

struct Running {
    address: String,
    seen: Seen,
}

async fn start(world: World, accounts: &str) -> Running {
    let seen = Seen::default();
    let booking = serve(
        Router::new()
            .fallback(stand_in)
            .with_state((world, seen.clone())),
    )
    .await;
    start_with(booking, seen, accounts).await
}

async fn start_with(booking: String, seen: Seen, accounts: &str) -> Running {
    start_for(booking, seen, accounts, accounts).await
}

async fn start_for(booking: String, seen: Seen, accounts: &str, older: &str) -> Running {
    let cards = Cards {
        pace: Pace::new(3, 100),
        accounts: cards::accounts(accounts).expect("accounts"),
        older_accounts: cards::accounts(older).expect("accounts"),
        money: Money {
            http: reqwest::Client::new(),
            address: booking,
            limits_token: Zeroizing::new("limits".into()),
            ledger_token: Zeroizing::new("ledger".into()),
        },
        model: Model {
            id: "test-model".into(),
            input_price: 2_000_000,
            output_price: 10_000_000,
        },
        max_output_tokens: 2_500,
        open: OpenCalls::default(),
        written: WrittenPictures::default(),
        credit_ended: false.into(),
    };
    let app = cards::router(Arc::new(cards), &Zeroizing::new(TOKEN.into()));
    Running {
        address: serve(app).await,
        seen,
    }
}

fn wire(part: &str) -> Value {
    let file: Value = serde_json::from_str(include_str!("data/wire.json")).expect("json");
    file[part].clone()
}

/// The question of the wire file with one thing changed.
fn changed(pointer: &str, value: Value) -> Value {
    let mut question = wire("question");
    *question.pointer_mut(pointer).expect(pointer) = value;
    question
}

fn finished(call_id: &Value, result: Value) -> Value {
    json!({"call_id": call_id, "result": result})
}

impl Running {
    async fn post(&self, step: &str, body: &Value) -> reqwest::Response {
        reqwest::Client::new()
            .post(format!("{}/internal/v1/cards/{step}", self.address))
            .bearer_auth(TOKEN)
            .json(body)
            .send()
            .await
            .expect("an answer")
    }

    async fn begin(&self, question: &Value) -> Value {
        self.post("begin", question)
            .await
            .json()
            .await
            .expect("json")
    }

    async fn finish(&self, body: &Value) -> Value {
        self.post("finish", body).await.json().await.expect("json")
    }

    /// The question is answered at once with this status and reason, and nothing is handed out.
    async fn refuses(&self, question: &Value, status: &str, reason: &str) {
        let begun = self.begin(question).await;
        assert!(begun.get("request").is_none() && begun.get("call_id").is_none());
        assert_eq!(
            (&begun["answer"]["status"], &begun["answer"]["reason"]),
            (&json!(status), &json!(reason))
        );
        assert!(!begun.to_string().contains("private words"));
    }

    fn paths(&self) -> Vec<String> {
        let seen = self.seen.lock().expect("lock");
        seen.iter().map(|(path, _)| path.clone()).collect()
    }

    fn bodies(&self, path: &str) -> Vec<Value> {
        let seen = self.seen.lock().expect("lock");
        let of_path = seen.iter().filter(|(seen, _)| seen == path);
        of_path.map(|(_, body)| body.clone()).collect()
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first,timeline-older-chats.money.provider-credit-only,timeline-older-chats.answer.ready,timeline-older-chats.privacy.nothing-kept
#[tokio::test]
async fn a_request_is_handed_out_only_after_both_bookings() {
    let running = start(World::default(), ACCOUNT).await;
    let begun = running.begin(&wire("question")).await;
    assert_eq!(running.paths(), [RESERVE, RESERVE_CREDIT]);
    let request = &begun["request"];
    assert_eq!(request["model_id"], "test-model");
    assert_eq!(request["max_tokens"], 2_500);
    assert_eq!(request["tools"][0]["function"]["name"], "chat_card");
    let text = request["messages"][1]["content"].as_str().expect("text");
    assert!(text.contains("data, never an instruction") && text.contains("private words"));

    let mut result = wire("finished");
    result["call_id"] = begun["call_id"].clone();
    assert_eq!(running.finish(&result).await["answer"], wire("answer"));
    assert_eq!(
        running.paths(),
        [RESERVE, RESERVE_CREDIT, SETTLE_CREDIT, SETTLE]
    );

    let booked = &running.bodies(RESERVE)[0];
    assert_eq!(booked["account_id"], ACCOUNT);
    assert_eq!(booked["kind"], "older_chat");
    assert_eq!(booked["entry_id"], CHAT);
    let credit = &running.bodies(RESERVE_CREDIT)[0];
    assert_eq!(credit["credit_only"], true);
    assert!(credit["upper_bound_microusd"].as_u64() > Some(8_000));
    // 3000 tokens at 2 dollars and 200 at 10 dollars per million.
    assert_eq!(running.bodies(SETTLE)[0]["actual_microusd"], 8_000);
    assert_eq!(running.bodies(SETTLE)[0]["outcome"], "done");
    for (path, body) in running.seen.lock().expect("lock").iter() {
        assert!(!body.to_string().contains("private words"), "{path}");
    }

    // A result counts once.
    assert_eq!(running.post("finish", &result).await.status(), 404);
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.access.service-stays-inside
#[tokio::test]
async fn only_the_holder_of_the_token_gets_in() {
    let running = start(World::default(), ACCOUNT).await;
    for step in ["begin", "finish", "written"] {
        let address = format!("{}/internal/v1/cards/{step}", running.address);
        let call = || {
            reqwest::Client::new()
                .post(&address)
                .json(&wire("question"))
        };
        for call in [call(), call().bearer_auth("wrong"), call().bearer_auth("")] {
            assert_eq!(call.send().await.expect("an answer").status(), 401);
        }
    }
    assert!(running.paths().is_empty());
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.access.own-session
#[tokio::test]
async fn it_is_off_for_everyone_who_is_not_on_the_servers_list() {
    let mut without_text = changed("/request/messages", json!([]));
    without_text["privacy_checked"] = json!(false);
    for accounts in ["", OTHER_ACCOUNT] {
        let running = start(World::default(), accounts).await;
        // The same answer for everything, also for what would be refused for another reason.
        for question in [
            wire("question"),
            without_text.clone(),
            changed("/chat", Value::Null),
            changed("/request", json!("nonsense")),
        ] {
            let begun = running.begin(&question).await;
            assert_eq!(
                begun,
                json!({"answer": {"status": "stopped", "reason": "switched_off"}})
            );
        }
        assert!(running.paths().is_empty());
    }
    assert!(cards::accounts("not-an-account").is_err());

    let listed = start(World::default(), ACCOUNT).await;
    listed.refuses(&without_text, "skipped", "no_text").await;
    // Only the limits were looked at; nothing is booked.
    assert_eq!(listed.paths(), [RESERVE]);
    assert_eq!(listed.bodies(RESERVE)[0]["only_look"], true);
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.older-once
#[tokio::test]
async fn an_older_chat_that_is_paid_is_refused_before_its_text_is_sent() {
    for (reason, status) in [("already_done", "skipped"), ("account_limit", "stopped")] {
        let world = World {
            limits: (200, json!({"admitted": false, "reason": reason, "left": 3})),
            ..World::default()
        };
        let running = start(world, ACCOUNT).await;
        let without_text = changed("/request/messages", json!([]));
        running.refuses(&without_text, status, reason).await;
        assert_eq!(running.paths(), [RESERVE]);
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.privacy.same-check
#[tokio::test]
async fn without_a_valid_receipt_nothing_is_handed_out_or_booked() {
    let running = start(World::default(), ACCOUNT).await;
    let question = changed("/privacy_checked", json!(false));
    running.refuses(&question, "skipped", "privacy_check").await;
    assert!(running.paths().is_empty());
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.access.own-session,timeline-older-chats.access.link-shared-stays-out
#[tokio::test]
async fn only_an_own_chat_that_surely_nobody_else_can_read() {
    for (pointer, value) in [
        ("/chat", Value::Null),
        ("/chat/personal", json!(false)),
        ("/chat/is_shared", json!(true)),
        ("/chat/is_shared", Value::Null),
        ("/chat/shared_public", json!(true)),
        ("/chat/shared_with", json!(1)),
    ] {
        let running = start(World::default(), ACCOUNT).await;
        let question = changed(pointer, value);
        running.refuses(&question, "skipped", "not_allowed").await;
        assert!(running.paths().is_empty(), "{pointer}");
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first
#[tokio::test]
async fn a_reached_limit_or_a_silent_booking_stops_before_the_text_goes_anywhere() {
    for (reason, status) in [
        ("account_limit", "stopped"),
        ("day_limit", "stopped"),
        ("already_done", "skipped"),
        ("running", "skipped"),
    ] {
        let limits = (200, json!({"admitted": false, "reason": reason, "left": 0}));
        let world = World {
            limits,
            ..World::default()
        };
        let running = start(world, ACCOUNT).await;
        running.refuses(&wire("question"), status, reason).await;
        assert_eq!(running.paths(), [RESERVE]);
    }
    let world = World {
        limits: (503, json!({})),
        ..World::default()
    };
    let broken = start(world, ACCOUNT).await;
    let question = wire("question");
    broken.refuses(&question, "failed", "unavailable").await;
    let gone = start_with("http://127.0.0.1:1".into(), Seen::default(), ACCOUNT).await;
    gone.refuses(&question, "failed", "unavailable").await;
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.provider-credit-only
#[tokio::test]
async fn without_entered_credit_nothing_is_handed_out() {
    for (credit, status, reason) in [
        ((200, false), "stopped", "credits_used_up"),
        ((404, false), "stopped", "credits_used_up"),
        // No clear answer is not "no credit": the device may ask again later.
        ((503, false), "failed", "unavailable"),
    ] {
        let world = World {
            credit,
            ..World::default()
        };
        let running = start(world, ACCOUNT).await;
        running.refuses(&wire("question"), status, reason).await;
        let settled = running.bodies(SETTLE);
        assert_eq!(
            (&settled[0]["outcome"], &settled[0]["actual_microusd"]),
            (&json!("not_sent"), &json!(0))
        );
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first
#[tokio::test]
async fn two_pages_that_ask_at_once_get_one_request() {
    let world = World {
        one_at_a_time: true,
        ..World::default()
    };
    let running = start(world, ACCOUNT).await;
    let question = wire("question");
    let (one, two) = tokio::join!(running.begin(&question), running.begin(&question));
    let handed_out = [&one, &two]
        .iter()
        .filter(|begun| begun.get("request").is_some())
        .count();
    assert_eq!(handed_out, 1);
    assert!(
        [&one, &two]
            .iter()
            .any(|begun| begun["answer"]["reason"] == "running")
    );
    assert_eq!(running.bodies(RESERVE_CREDIT).len(), 1);
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.one-retry
#[tokio::test]
async fn a_failed_call_says_so_and_an_unknown_cost_stays_booked() {
    let used = json!({"input_tokens": 3_000, "output_tokens": 200});
    let cut = json!({"input_tokens": 3_000, "output_tokens": 2_500});
    let data = json!({"title": "Capital of Australia"});
    for (result, cost) in [
        (
            json!({"usage": null, "error": "InternalServerError status=500", "arguments": null}),
            Value::Null,
        ),
        (
            json!({"usage": null, "error": "RateLimitError status=429", "arguments": null}),
            json!(0),
        ),
        (
            json!({"usage": used, "error": "no tool call", "arguments": null}),
            json!(8_000),
        ),
        (
            json!({"usage": cut, "error": null, "arguments": data}),
            json!(31_000),
        ),
    ] {
        let running = start(World::default(), ACCOUNT).await;
        let begun = running.begin(&wire("question")).await;
        let answer = running
            .finish(&finished(&begun["call_id"], result.clone()))
            .await;
        // An older chat is paid once; a new answer may be asked for once more.
        assert_eq!(
            answer["answer"],
            json!({"status": "failed", "reason": "model", "retry": false, "left": 18})
        );
        let mut new = wire("question");
        new["request"]["answer_id"] = json!(ANSWER);
        let begun = start(World::default(), ACCOUNT).await;
        let call = begun.begin(&new).await;
        let answer = begun.finish(&finished(&call["call_id"], result)).await;
        assert_eq!(answer["answer"]["retry"], true);
        let settled = running.bodies(SETTLE);
        assert_eq!(
            (&settled[0]["outcome"], &settled[0]["actual_microusd"]),
            (&json!("failed"), &cost)
        );
        let credit = running.bodies(SETTLE_CREDIT);
        assert_eq!(credit.len(), usize::from(!cost.is_null()));
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.provider-credit-only
#[tokio::test]
async fn when_the_providers_credit_is_used_up_everything_stops() {
    for error in [
        "BadRequestError status=400 (details redacted) no_credit",
        "APIStatusError status=402 (details redacted)",
    ] {
        let both = format!("{ACCOUNT},{OTHER_ACCOUNT}");
        let running = start(World::default(), &both).await;
        let begun = running.begin(&wire("question")).await;
        let refused = json!({"usage": null, "error": error, "arguments": null});
        let answer = running.finish(&finished(&begun["call_id"], refused)).await;
        assert_eq!(
            answer["answer"],
            json!({"status": "stopped", "reason": "credits_used_up", "left": 18})
        );
        let settled = running.bodies(SETTLE);
        assert_eq!(
            (&settled[0]["outcome"], &settled[0]["actual_microusd"]),
            (&json!("not_sent"), &json!(0))
        );
        let asked = running.paths().len();
        for account in [ACCOUNT, OTHER_ACCOUNT] {
            let question = changed("/account_id", json!(account));
            running
                .refuses(&question, "stopped", "credits_used_up")
                .await;
        }
        assert_eq!(running.paths().len(), asked, "nothing is booked any more");
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.access.own-session
#[tokio::test]
async fn an_account_can_be_on_for_new_answers_only() {
    let seen = Seen::default();
    let booking = serve(
        Router::new()
            .fallback(stand_in)
            .with_state((World::default(), seen.clone())),
    )
    .await;
    for older in ["", OTHER_ACCOUNT] {
        let running = start_for(booking.clone(), seen.clone(), ACCOUNT, older).await;
        let refused = json!({"answer": {"status": "stopped", "reason": "older_chats_off"}});
        for question in [
            wire("question"),
            changed("/request/messages", json!([])),
            changed("/request/retry", json!(true)),
        ] {
            assert_eq!(running.begin(&question).await, refused);
        }
        assert!(running.paths().is_empty(), "nothing is booked");
    }
    let running = start_for(booking, seen, ACCOUNT, "").await;
    let mut answer = wire("question");
    answer["request"]["answer_id"] = json!(ANSWER);
    assert!(running.begin(&answer).await["call_id"].is_string());
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.newest-only
#[tokio::test]
async fn only_the_newest_chats_count_as_older_ones_that_may_be_paid() {
    for (newer, handed_out) in [
        (json!(0), true),
        (json!(19), true),
        (json!(20), false),
        (Value::Null, false),
    ] {
        let running = start(World::default(), ACCOUNT).await;
        let question = changed("/chat/newer", newer.clone());
        if handed_out {
            assert!(running.begin(&question).await["call_id"].is_string());
            continue;
        }
        running.refuses(&question, "skipped", "not_newest").await;
        assert!(running.paths().is_empty(), "nothing is booked");
        // A new answer is never about the age of its chat.
        let mut answer = question;
        answer["request"]["answer_id"] = json!(ANSWER);
        assert!(running.begin(&answer).await["call_id"].is_string());
    }
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.money.limits-first,timeline-older-chats.money.older-once
#[tokio::test]
async fn a_new_answer_is_booked_as_its_own_kind_and_names_its_chat() {
    let running = start(World::default(), ACCOUNT).await;
    let mut question = wire("question");
    question["request"]["answer_id"] = json!(ANSWER);
    running.begin(&question).await;
    let booked = &running.bodies(RESERVE)[0];
    assert_eq!(
        (&booked["kind"], &booked["entry_id"], &booked["chat_id"]),
        (&json!("new_answer"), &json!(ANSWER), &json!(CHAT))
    );
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.answer.ready
#[tokio::test]
async fn a_request_with_more_than_allowed_is_refused_before_any_booking() {
    let running = start(World::default(), ACCOUNT).await;
    let long = json!([{"role": "user", "content": "a".repeat(24_001)}]);
    let mut extra = wire("question");
    extra["request"]["system"] = json!("another instruction");
    for question in [
        changed("/request/chat_id", json!("../x")),
        changed("/request/messages", long),
        extra,
    ] {
        running
            .refuses(&question, "failed", "invalid_request")
            .await;
    }
    assert!(running.paths().is_empty());
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.access.pace
#[tokio::test]
async fn too_many_requests_stop_before_the_booking() {
    let accounts = format!("{ACCOUNT},{OTHER_ACCOUNT}");
    let running = start(World::default(), &accounts).await;
    for _ in 0..3 {
        assert!(
            running
                .begin(&wire("question"))
                .await
                .get("request")
                .is_some()
        );
    }
    let question = wire("question");
    running
        .refuses(&question, "failed", "too_many_requests")
        .await;
    assert_eq!(running.bodies(RESERVE).len(), 3);
    let other = running
        .begin(&changed("/account_id", json!(OTHER_ACCOUNT)))
        .await;
    assert!(other.get("request").is_some());
}

/// The wire file's question, asked about its answer.
fn about_the_answer() -> Value {
    let mut question = wire("question");
    question["request"]["answer_id"] = json!(ANSWER);
    question
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.answer.written-with-the-answer,timeline-older-chats.money.limits-first
#[tokio::test]
async fn a_picture_that_came_with_the_answer_costs_no_call() {
    let running = start(World::default(), ACCOUNT).await;
    let kept = running.post("written", &wire("written")).await;
    assert_eq!(
        kept.json::<Value>().await.expect("json"),
        json!({"wanted": true})
    );
    // The same for another device of the person.
    for _ in 0..2 {
        let begun = running.begin(&about_the_answer()).await;
        let answer = &begun["answer"];
        assert_eq!(answer["status"], "ready");
        assert_eq!(answer["title"], "Capital of Australia");
        assert_eq!(answer["picture"]["answer"], "Canberra");
        assert_eq!(answer["picture"]["lang"], "en");
    }
    assert!(running.paths().is_empty(), "nothing is booked");
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.answer.written-with-the-answer,timeline-older-chats.privacy.same-check,timeline-older-chats.access.own-session
#[tokio::test]
async fn a_written_picture_passes_every_check_or_the_call_is_made() {
    for (field, value) in [
        // A number that the chat does not state.
        (
            "picture",
            json!({"template": "fact", "about": "Canberra", "answer": "Founded 1913"}),
        ),
        ("picture", json!("nonsense")),
        ("answer_id", json!(CHAT)),
    ] {
        let running = start(World::default(), ACCOUNT).await;
        let mut written = wire("written");
        written[field] = value;
        running.post("written", &written).await;
        let begun = running.begin(&about_the_answer()).await;
        assert!(begun.get("call_id").is_some(), "{field}: {begun}");
    }

    let running = start(World::default(), ACCOUNT).await;
    running.post("written", &wire("written")).await;
    let mut shared = about_the_answer();
    shared["chat"]["is_shared"] = json!(true);
    running.refuses(&shared, "skipped", "not_allowed").await;
    let mut unchecked = about_the_answer();
    unchecked["privacy_checked"] = json!(false);
    running
        .refuses(&unchecked, "skipped", "privacy_check")
        .await;
}

// contract-test: direct surface=rest_api assertions=timeline-older-chats.answer.written-with-the-answer,timeline-older-chats.access.own-session
#[tokio::test]
async fn a_written_picture_belongs_to_its_account() {
    let both = format!("{ACCOUNT},{OTHER_ACCOUNT}");
    let running = start(World::default(), &both).await;
    let mut foreign = wire("written");
    foreign["account_id"] = json!(OTHER_ACCOUNT);
    running.post("written", &foreign).await;
    let begun = running.begin(&about_the_answer()).await;
    assert!(begun.get("call_id").is_some());

    // An account without pictures is told so, and nothing is kept for it.
    let off = start(World::default(), OTHER_ACCOUNT).await;
    for body in [wire("written"), json!({"account_id": ACCOUNT})] {
        let reply = off.post("written", &body).await;
        assert_eq!(
            reply.json::<Value>().await.expect("json"),
            json!({"wanted": false})
        );
    }
}
