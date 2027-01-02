//! One call against a local model server and a stand-in for the API: the order
//! of the checks, what is dropped, and that nothing is heard too early.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{
    AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, ReadHalf,
    WriteHalf,
};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};

const TURN: &str = "t1";
const WORDS: &str = "How do I water mint";
const READY_MADE: &str = "Let me think about that.";

type Asked = Arc<Mutex<Vec<(String, String)>>>;

/// Answers in the voice of the Mate it was asked as, in pieces 40 ms apart.
async fn model_server() -> (String, Asked) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("a free loopback port");
    let address = listener.local_addr().expect("a bound address");
    let asked = Asked::default();
    let seen = asked.clone();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let seen = seen.clone();
            tokio::spawn(async move {
                let mut request = Vec::new();
                let body = loop {
                    let mut chunk = [0; 4096];
                    let size = socket.read(&mut chunk).await.unwrap_or(0);
                    if size == 0 {
                        return;
                    }
                    request.extend_from_slice(&chunk[..size]);
                    let text = String::from_utf8_lossy(&request);
                    if let Some((_, body)) = text.split_once("\r\n\r\n")
                        && let Ok(body) = serde_json::from_str::<Value>(body)
                    {
                        break body;
                    }
                };
                let messages = body["messages"].as_array().cloned().unwrap_or_default();
                let content = |message: Option<&Value>| {
                    message
                        .and_then(|message| message["content"].as_str())
                        .unwrap_or("")
                        .to_owned()
                };
                let (system, words) = (content(messages.first()), content(messages.last()));
                if String::from_utf8_lossy(&request).starts_with("POST /refuses") {
                    let refusal =
                        "HTTP/1.1 402 X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
                    let _ = socket.write_all(refusal.as_bytes()).await;
                    return;
                }
                let mate = if system.contains("Gardener") {
                    "Gardener"
                } else {
                    "Generalist"
                };
                seen.lock()
                    .expect("no test panicked while holding it")
                    .push((mate.into(), words.clone()));
                let head = "HTTP/1.1 200 X\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n";
                let _ = socket.write_all(head.as_bytes()).await;
                let pieces = if words.contains("weather") {
                    vec!["[[HAND".to_owned(), "OFF]]".to_owned()]
                } else if words.contains("news") {
                    let parts = ["[[HAND", "OFF]] I am looking", " it up now. And", " more"];
                    parts.map(str::to_owned).to_vec()
                } else if words.contains("details") {
                    let data = if words.contains("broken") {
                        "{\"template\":"
                    } else {
                        "{\"template\":\"fact\",\"answer\":\"Moist\"}"
                    };
                    vec![
                        "Keep it moist.\n```answer_picture\n".to_owned(),
                        format!("{data}\n"),
                        "```\nWater it at the".to_owned(),
                        " root.\n<<suggested_followup_message>>How often?<</suggested_followup_message>>"
                            .to_owned(),
                    ]
                } else if words.contains("picture") {
                    let parts = [
                        "Keep it moist. ",
                        "Enjoy.\n<<suggested_followup_message>>How often?",
                        "<</suggested_followup_message>>\n```answer_",
                        "picture\n{\"template\":\"fact\",",
                        "\"answer\":\"Moist\"}\n```",
                    ];
                    parts.map(str::to_owned).to_vec()
                } else if words.contains("slowly") {
                    sleep(Duration::from_secs(3)).await;
                    vec!["Too late.".to_owned()]
                } else {
                    vec![
                        format!("{mate} on {words}. "),
                        "Keep it moist. ".to_owned(),
                        "Enjoy.\n<<suggested_followup_message>>How".to_owned(),
                        " often?<</suggested_followup_message>>".to_owned(),
                    ]
                };
                for piece in pieces {
                    let data = piece.contains("\"Moist\"");
                    let wait = if data && words.contains("late") {
                        10_000
                    } else {
                        40
                    };
                    sleep(Duration::from_millis(wait)).await;
                    let event = json!({"id": "r1", "choices": [{"delta": {"content": piece}}]});
                    let _ = socket
                        .write_all(format!("data: {event}\n\n").as_bytes())
                        .await;
                }
                let end = json!({"choices": [{"delta": {}, "finish_reason": "stop"}],
                                 "usage": {"prompt_tokens": 11, "completion_tokens": 4}});
                let _ = socket
                    .write_all(format!("data: {end}\n\ndata: [DONE]\n\n").as_bytes())
                    .await;
            });
        }
    });
    (format!("http://{address}"), asked)
}

/// Stand-in for the API with one engine behind it.
struct Call {
    input: WriteHalf<DuplexStream>,
    events: Lines<BufReader<ReadHalf<DuplexStream>>>,
    engine: JoinHandle<std::io::Result<()>>,
    asked: Asked,
    /// Answer of each function of the API; the defaults allow everything.
    answers: BTreeMap<&'static str, Value>,
    /// The function whose first answer waits for the end of the next one.
    slow: Option<&'static str>,
    /// Functions the engine called, with their arguments.
    calls: Vec<(String, String, Value)>,
}

fn decision(category: &str) -> Value {
    json!({"mate_id": format!("{category}-mate"), "category": category, "language": "en", "supportive": false,
           "extra": {
        "direct_needs_tools": 0.1, "needs_detailed_context": 0.1, "needs_related_work": 0.1,
        "china_sensitive": 0.1, "enable_subchats": 0.1, "model_llm": 0.1, "model_image": 0.1,
        "model_video": 0.1, "model_audio": 0.1, "complexity": "low", "preview": "none",
    }})
}

async fn start() -> Call {
    start_with(&["answers"]).await
}

/// Models are named after the path that decides how the server treats them.
async fn start_with(models: &[&str]) -> Call {
    open(models, false).await
}

async fn open(models: &[&str], typed: bool) -> Call {
    let (url, asked) = model_server().await;
    let (near, far) = tokio::io::duplex(1 << 16);
    let (engine_in, engine_out) = tokio::io::split(far);
    let engine = tokio::spawn(openmates_voice_engine::run(engine_in, engine_out));
    let (events, input) = tokio::io::split(near);
    let mut call = Call {
        input,
        events: BufReader::new(events).lines(),
        engine,
        asked,
        answers: BTreeMap::from([
            (
                "history",
                json!({"rows": [], "messages": [], "failures": 0, "cached": 0, "stored": 0,
                               "archived": 0, "clock": "Noon"}),
            ),
            ("decide", decision("general")),
            ("message_ids", json!([TURN])),
            ("safe", json!(true)),
            ("track", json!(true)),
            ("record", json!(true)),
            ("speak", json!(true)),
            ("picture", json!(true)),
        ]),
        slow: None,
        calls: Vec::new(),
    };
    call.send(json!({"op": "open", "setup": {
        "chat": "chat", "typed": typed, "category": "general", "language": "en",
        "prompt": {
            "base": {"base_ethics_instruction": "Ethics", "base_privacy_instruction": "Privacy",
                     "creator_and_used_model_instruction": "You are {MODEL_NAME}"},
            "mates": {"general": "Generalist", "plants": "Gardener"}, "voice": "", "delivery": "",
            "questions": "", "no_suggestions": "", "suggestion_reminder": "", "apps": [],
            "apps_enabled": true, "suggestions": true, "wikipedia": "en",
            "starts": {"en": READY_MADE, "de": "Ich schaue nach."},
        },
        "models": models.iter().map(|path| json!({
            "id": format!("maker/{path}"), "name": path, "server": "test",
            "server_model": format!("{url}/{path}"), "key": "synthetic",
        })).collect::<Vec<_>>(),
    }}))
    .await;
    call
}

fn admission(words: &str) -> Value {
    json!({"chat": "chat", "utterance": words, "history": [{"role": "user", "content": words}],
           "previous_category": null, "wellbeing_scores": null, "source_version": 1, "special": false})
}

impl Call {
    async fn send(&mut self, request: Value) {
        self.input
            .write_all(format!("{request}\n").as_bytes())
            .await
            .expect("the engine reads");
    }

    async fn say(&mut self, turn: &str, words: &str) {
        self.send(json!({"op": "finished", "turn": turn, "text": words}))
            .await;
    }

    async fn admit(&mut self, turn: &str, admission: Value) {
        self.send(json!({"op": "admitted", "turn": turn, "admission": admission}))
            .await;
    }

    /// Serve the engine until `until` holds for an event or a quiet second passes.
    async fn serve(&mut self, until: impl Fn(&Value) -> bool) -> Option<Value> {
        let mut held = None;
        while let Ok(line) = timeout(Duration::from_secs(1), self.events.next_line()).await {
            let line = line.expect("the pipe is open")?;
            let event: Value = serde_json::from_str(&line).expect("one JSON object per line");
            if event["ev"] == "call" {
                let name = event["name"].as_str().expect("a function").to_owned();
                let value = self
                    .answers
                    .get(name.as_str())
                    .cloned()
                    .unwrap_or(Value::Null);
                let turn = event["turn"].as_str().unwrap_or("").to_owned();
                self.calls.push((name.clone(), turn, event["args"].clone()));
                let reply = json!({"op": "reply", "id": event["id"], "value": value});
                if self.slow == Some(name.as_str()) {
                    self.slow = None;
                    held = Some(reply);
                } else {
                    self.send(reply).await;
                    if let Some(reply) = held.take() {
                        sleep(Duration::from_millis(100)).await;
                        self.send(reply).await;
                    }
                }
            }
            if until(&event) {
                return Some(event);
            }
        }
        None
    }

    async fn verdict(&mut self) -> bool {
        self.serve(|event| event["ev"] == "verdict")
            .await
            .expect("a verdict")["spoken"]
            == true
    }

    fn called(&self, name: &str) -> Vec<&Value> {
        self.calls
            .iter()
            .filter(|call| call.0 == name)
            .map(|call| &call.2)
            .collect()
    }

    fn heard_nothing(&self) -> bool {
        ["track", "record", "speak"]
            .iter()
            .all(|name| self.called(name).is_empty())
    }
}

fn is_final(event: &Value) -> bool {
    event["name"] == "record" && event["args"]["answer"]["state"] != "pending"
}

#[tokio::test]
async fn speaks_a_checked_answer_and_hands_the_same_text_over() {
    let mut call = start().await;
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission(WORDS)).await;
    let last = call.serve(is_final).await.expect("a final copy");
    let answer = &last["args"]["answer"];
    let text = format!("Generalist on {WORDS}. Keep it moist. Enjoy.\n");
    assert_eq!(answer["state"], "done");
    assert_eq!(last["args"]["text"], text);
    assert_eq!(answer["suggestion"], "How often?");
    assert_eq!(last["args"]["model"], "maker/answers");
    assert_eq!(answer["usage"]["fields"]["input_tokens"], 11);
    assert_eq!(last["args"]["utterance"], WORDS);
    let order: Vec<&str> = call.calls.iter().map(|call| call.0.as_str()).collect();
    let place = |name: &str| {
        order
            .iter()
            .position(|call| *call == name)
            .expect("it was called")
    };
    for before in ["decide", "message_ids", "safe"] {
        assert!(
            place(before) < place("track"),
            "{before} comes before sound: {order:?}"
        );
    }
    assert!(place("track") < place("record") && place("record") < place("speak"));
    let copies = call.called("record");
    assert_eq!(copies[0]["first"], true);
    assert!(copies[1..].iter().all(|copy| copy["first"] == false));
    let spoken = call.called("speak");
    assert_eq!(spoken[0]["text"], format!("Generalist on {WORDS}. "));
    assert_eq!(call.called("safe")[0]["text"], spoken[0]["text"]);
    assert_eq!(
        *spoken[spoken.len() - 1],
        json!({"text": text, "done": true})
    );
}

#[tokio::test]
async fn prepares_on_unfinished_words_and_stays_silent_until_admission() {
    let mut call = start().await;
    call.send(json!({"op": "heard", "turn": TURN, "text": WORDS}))
        .await;
    assert!(
        call.serve(|event| event["name"] == "voice_direct_speculated")
            .await
            .is_some()
    );
    call.say(TURN, WORDS).await;
    assert!(call.serve(|event| event["ev"] == "verdict").await.is_none());
    assert!(call.heard_nothing());
    let asked = call.asked.lock().expect("no test panicked").clone();
    assert_eq!(
        asked.iter().filter(|(_, words)| words == WORDS).count(),
        1,
        "the early answer is reused"
    );
    call.admit(TURN, admission(WORDS)).await;
    assert!(call.verdict().await);
}

/// Every further word uses up one early answer; the pause allows one more.
#[tokio::test]
async fn a_confirmed_pause_prepares_the_last_words_of_a_long_question() {
    let mut call = start().await;
    let mut words = String::from("Tell me");
    call.send(json!({"op": "heard", "turn": TURN, "text": words}))
        .await;
    assert!(
        call.serve(|event| event["name"] == "voice_direct_speculated")
            .await
            .is_some()
    );
    for number in 0..16 {
        words.push_str(&format!(" word{number}"));
        call.send(json!({"op": "heard", "turn": TURN, "text": words}))
            .await;
        sleep(Duration::from_millis(110)).await;
    }
    let prepared = |call: &Call, words: &str| {
        let asked = call.asked.lock().expect("no test panicked");
        asked.iter().filter(|(_, asked)| asked == words).count()
    };
    assert_eq!(prepared(&call, &words), 0, "the bound holds while speaking");
    call.send(json!({"op": "heard", "turn": TURN, "text": words, "quiet": true}))
        .await;
    sleep(Duration::from_millis(200)).await;
    assert_eq!(prepared(&call, &words), 1);
    call.say(TURN, &words).await;
    assert!(call.serve(|event| event["ev"] == "verdict").await.is_none());
    assert!(call.heard_nothing(), "a pause alone never causes speech");
    assert_eq!(prepared(&call, &words), 1, "the early answer is reused");
}

#[tokio::test]
async fn an_answer_for_another_chat_is_never_used_here() {
    let mut call = start().await;
    call.say(TURN, WORDS).await;
    let mut elsewhere = admission(WORDS);
    elsewhere["chat"] = json!("another");
    call.admit(TURN, elsewhere).await;
    assert!(!call.verdict().await);
    call.serve(|_| false).await;
    assert!(call.heard_nothing());
}

#[tokio::test]
async fn a_corrected_sentence_loses_its_prepared_answer() {
    let mut call = start().await;
    call.say(TURN, WORDS).await;
    assert!(
        call.serve(|event| event["name"] == "voice_direct_first_clause_allowed")
            .await
            .is_some()
    );
    call.send(json!({"op": "drop", "turn": TURN})).await;
    assert!(!call.verdict().await);
    call.admit(TURN, admission(WORDS)).await;
    assert!(!call.verdict().await);
    call.say("t2", "No I mean the basil").await;
    call.answers.insert("message_ids", json!(["t2"]));
    call.admit("t2", admission("No I mean the basil")).await;
    call.serve(is_final)
        .await
        .expect("the correction is answered");
    assert!(
        call.calls
            .iter()
            .filter(|call| call.0 == "speak")
            .all(|call| call.1 == "t2")
    );
}

#[tokio::test]
async fn each_failed_check_leaves_the_turn_to_the_ordinary_path() {
    let mut supportive = decision("general");
    supportive["supportive"] = json!(true);
    let cases: [(&'static str, Value, &[&str]); 7] = [
        ("safe", json!(false), &["track", "record", "speak"]),
        ("decide", Value::Null, &["track", "record", "speak"]),
        ("decide", supportive, &["track", "record", "speak"]),
        (
            "message_ids",
            json!(["new", TURN]),
            &["track", "record", "speak"],
        ),
        ("history", Value::Null, &["track", "record", "speak"]),
        ("track", json!(false), &["record", "speak"]),
        ("record", json!(false), &["speak"]),
    ];
    for (name, value, never) in cases {
        let mut call = start().await;
        call.answers.insert(name, value);
        call.say(TURN, WORDS).await;
        call.admit(TURN, admission(WORDS)).await;
        assert!(!call.verdict().await, "{name}");
        call.serve(|_| false).await;
        if name == "decide" {
            assert!(call.called("voice_ahead").is_empty(), "no right to speak");
        }
        for later in never {
            assert!(
                call.called(later).is_empty(),
                "{later} ran although {name} refused"
            );
        }
    }
}

#[tokio::test]
async fn changed_words_use_the_ordinary_path() {
    let mut call = start().await;
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission("Something else entirely")).await;
    assert!(!call.verdict().await);
    assert!(call.heard_nothing());
    assert!(call.called("voice_ahead").is_empty());
}

#[tokio::test]
async fn the_first_clause_is_voiced_during_its_check_and_heard_after_it() {
    let mut call = start().await;
    call.slow = Some("safe");
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission(WORDS)).await;
    call.serve(is_final).await.expect("a final copy");
    let ahead = call.called("voice_ahead");
    assert_eq!(ahead.len(), 1);
    let track = call.called("track")[0];
    for field in ["mate_id", "language", "text"] {
        assert_eq!(ahead[0][field], track[field], "{field}");
    }
    assert_eq!(ahead[0]["text"], call.called("safe")[0]["text"]);
}

/// Ask `words` and return the text that was heard while the worker takes over.
async fn handed_over(call: &mut Call, words: &str, admitted: Value) -> String {
    call.say(TURN, words).await;
    call.admit(TURN, admitted).await;
    let last = call.serve(is_final).await.expect("a final copy");
    let (text, answer) = (last["args"]["text"].clone(), &last["args"]["answer"]);
    assert_eq!(answer["state"], "handed", "the worker gives the answer");
    assert_eq!(answer["usage"], Value::Null);
    let spoken = call.called("speak");
    assert!(spoken.iter().all(|said| said["done"] == false));
    let text = text.as_str().expect("a text").to_owned();
    assert_eq!(
        spoken[spoken.len() - 1]["text"],
        format!("{text}\n\n"),
        "the worker's answer starts a paragraph of its own"
    );
    let checked = call.called("safe");
    assert!(
        checked.iter().any(|check| check["text"] == text.as_str()),
        "every sentence is checked"
    );
    assert!(
        spoken
            .iter()
            .all(|said| !said["text"].to_string().contains("HANDOFF"))
    );
    text
}

#[tokio::test]
async fn hands_over_with_the_models_own_sentence() {
    for early in [false, true] {
        let mut call = start().await;
        let words = "What is in the news";
        if early {
            call.send(json!({"op": "heard", "turn": TURN, "text": words}))
                .await;
            sleep(Duration::from_millis(300)).await;
        }
        let text = handed_over(&mut call, words, admission(words)).await;
        assert_eq!(text, "I am looking it up now.", "early {early}");
    }
}

#[tokio::test]
async fn a_handover_without_words_gets_the_ready_made_sentence() {
    for words in ["What is the weather", "Answer slowly"] {
        let mut call = start().await;
        let text = handed_over(&mut call, words, admission(words)).await;
        assert_eq!(text, READY_MADE, "{words}");
    }
    let mut call = start().await;
    let mut german = decision("general");
    german["language"] = json!("de");
    call.answers.insert("decide", german);
    let words = "What is the weather";
    let text = handed_over(&mut call, words, admission(words)).await;
    assert_eq!(text, "Ich schaue nach.");
}

#[tokio::test]
async fn an_own_answer_is_never_heard_when_only_a_handover_is_allowed() {
    let mut special = admission(WORDS);
    special["special"] = json!(true);
    let mut tools = decision("general");
    tools["extra"]["direct_needs_tools"] = json!(0.9);
    for (decided, admitted) in [(decision("general"), special), (tools, admission(WORDS))] {
        let mut call = start().await;
        call.answers.insert("decide", decided);
        assert_eq!(handed_over(&mut call, WORDS, admitted).await, READY_MADE);
    }
}

#[tokio::test]
async fn an_unsupported_language_has_no_ready_made_sentence() {
    let mut call = start().await;
    let mut other = decision("general");
    other["language"] = json!("xx");
    call.answers.insert("decide", other);
    call.say(TURN, "What is the weather").await;
    call.admit(TURN, admission("What is the weather")).await;
    assert!(!call.verdict().await);
    assert!(call.heard_nothing());
}

#[tokio::test]
async fn a_later_clause_that_is_refused_is_neither_heard_nor_saved() {
    let mut call = start().await;
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission(WORDS)).await;
    call.serve(|event| event["name"] == "voice_direct_first_clause_allowed")
        .await
        .expect("the first clause is allowed");
    call.answers.insert("safe", json!(false));
    let last = call.serve(is_final).await.expect("a final copy");
    assert_eq!(last["args"]["answer"]["state"], "aborted");
    assert_eq!(
        last["args"]["text"],
        format!("Generalist on {WORDS}. "),
        "the worker continues after the allowed clause"
    );
    assert!(
        call.called("speak")
            .iter()
            .all(|said| !said["text"].to_string().contains("moist"))
    );
}

#[tokio::test]
async fn answers_in_the_voice_of_the_decided_mate() {
    let mut call = start().await;
    call.answers.insert("decide", decision("plants"));
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission(WORDS)).await;
    let last = call.serve(is_final).await.expect("a final copy");
    assert!(
        last["args"]["text"]
            .as_str()
            .is_some_and(|text| text.starts_with("Gardener"))
    );
    assert!(
        call.called("speak")
            .iter()
            .all(|said| !said["text"].to_string().contains("Generalist"))
    );
    assert_eq!(call.called("track")[0]["mate_id"], "plants-mate");
}

#[tokio::test]
async fn interrupted_playback_still_completes_the_text() {
    let mut call = start().await;
    call.answers.insert("speak", json!(false));
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission(WORDS)).await;
    let last = call.serve(is_final).await.expect("a final copy");
    assert_eq!(last["args"]["answer"]["state"], "done");
    assert_eq!(call.called("speak").len(), 1);
}

#[tokio::test]
async fn a_hang_up_completes_the_spoken_answer_and_ends_the_engine() {
    let mut call = start().await;
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission(WORDS)).await;
    assert!(call.verdict().await);
    call.send(json!({"op": "hangup"})).await;
    let last = call.serve(is_final).await.expect("a final copy");
    assert_eq!(last["args"]["answer"]["state"], "done");
    let ended = timeout(Duration::from_secs(2), &mut call.engine)
        .await
        .expect("the engine ends");
    ended.expect("no panic").expect("a clean end");
}

#[tokio::test]
async fn an_unsaved_question_ends_its_answer() {
    let mut call = start().await;
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission(WORDS)).await;
    assert!(call.verdict().await);
    call.send(json!({"op": "saved", "turn": TURN, "ok": false}))
        .await;
    let last = call.serve(is_final).await.expect("a final copy");
    assert_eq!(last["args"]["answer"]["state"], "aborted");
}

#[tokio::test]
async fn private_looking_words_never_reach_a_model() {
    let mut call = start().await;
    call.send(json!({"op": "heard", "turn": TURN, "text": "My number is 0170 1234"}))
        .await;
    call.say(TURN, "My number is 0170 1234").await;
    call.serve(|_| false).await;
    let asked = call.asked.lock().expect("no test panicked").clone();
    assert!(
        asked.iter().all(|(_, words)| words == "Hello"),
        "only the warm-up was sent"
    );
}

#[tokio::test]
async fn a_broken_message_ends_the_engine_without_its_content() {
    let mut call = start().await;
    call.input
        .write_all(b"{\"op\":\"heard\",\"secret\":1}\n")
        .await
        .expect("the engine reads");
    let ended = timeout(Duration::from_secs(2), &mut call.engine)
        .await
        .expect("the engine ends");
    let error = ended.expect("no panic").expect_err("a broken message");
    assert_eq!(error.to_string(), "invalid message");
}

#[tokio::test]
async fn a_refusing_model_is_replaced_by_the_next_one() {
    let mut call = start_with(&["refuses", "answers"]).await;
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission(WORDS)).await;
    let last = call.serve(is_final).await.expect("a final copy");
    assert_eq!(last["args"]["model"], "maker/answers");
    assert_eq!(last["args"]["answer"]["state"], "done");
}

#[tokio::test]
async fn refusing_models_hand_over_with_the_ready_made_sentence() {
    let mut call = start_with(&["refuses"]).await;
    let text = handed_over(&mut call, WORDS, admission(WORDS)).await;
    assert_eq!(text, READY_MADE);
}

#[tokio::test]
async fn two_questions_in_a_row_never_mix() {
    let mut call = start().await;
    let next = "How big is a mint plant";
    call.answers.insert("message_ids", json!([]));
    call.say(TURN, WORDS).await;
    call.say("t2", next).await;
    call.admit(TURN, admission(WORDS)).await;
    call.admit("t2", admission(next)).await;
    for _ in 0..2 {
        call.serve(is_final).await.expect("a final copy");
    }
    for (turn, words) in [(TURN, WORDS), ("t2", next)] {
        for (_, _, args) in call.calls.iter().filter(|(name, of, _)| {
            of == turn && ["safe", "record", "speak"].contains(&name.as_str())
        }) {
            let text = args["text"].as_str().expect("a text");
            assert!(
                text.starts_with(&format!("Generalist on {words}.")),
                "{text}"
            );
        }
        assert!(
            call.calls
                .iter()
                .any(|(name, of, _)| name == "speak" && of == turn)
        );
    }
}

#[tokio::test]
async fn a_sentence_that_is_never_admitted_is_thrown_away() {
    let mut call = start().await;
    call.say(TURN, WORDS).await;
    while call.serve(|_| false).await.is_some() {}
    sleep(Duration::from_secs(10)).await;
    call.admit(TURN, admission(WORDS)).await;
    assert!(!call.verdict().await);
    assert!(call.heard_nothing());
}

#[tokio::test]
async fn a_history_slower_than_the_decision_is_awaited() {
    let mut call = start().await;
    call.slow = Some("history");
    call.say(TURN, WORDS).await;
    call.admit(TURN, admission(WORDS)).await;
    assert!(call.verdict().await);
    let order: Vec<&str> = call.calls.iter().map(|call| call.0.as_str()).collect();
    assert_eq!(order[..3], ["history", "decide", "message_ids"]);
}

/// The model writes the picture last: the voice has all words before, and the device can ask for the
/// picture as soon as the final copy is there.
#[tokio::test]
async fn the_picture_follows_the_last_words_and_is_never_spoken_or_shown() {
    let words = "How do I water mint in a picture";
    let mut call = start().await;
    call.say(TURN, words).await;
    call.admit(TURN, admission(words)).await;
    let last = call.serve(is_final).await.expect("a final copy");
    assert_eq!(last["args"]["answer"]["state"], "done");
    assert_eq!(last["args"]["answer"]["suggestion"], "How often?");
    assert_eq!(last["args"]["text"], "Keep it moist. Enjoy.\n");
    assert_eq!(
        *call.called("picture")[0],
        json!({"data": {"template": "fact", "answer": "Moist"}})
    );
    let place = |name: &str, words: &str| {
        call.calls
            .iter()
            .position(|call| call.0 == name && call.2.to_string().contains(words))
            .expect("it was called")
    };
    let all_spoken = place("speak", "Enjoy.");
    assert!(
        all_spoken < place("safe", "Moist\\\""),
        "the voice does not wait"
    );
    assert!(place("safe", "Moist\\\"") < place("picture", "Moist"));
    for name in ["speak", "record"] {
        assert!(
            call.called(name)
                .iter()
                .all(|args| !args.to_string().contains("template"))
        );
    }
}

/// Everything that was spoken for one question, and the final copy.
async fn spoken(words: &str, drawn: &Value) -> (Vec<Value>, Value) {
    let mut call = start().await;
    call.answers.insert("picture", drawn.clone());
    call.say(TURN, words).await;
    call.admit(TURN, admission(words)).await;
    let whole = |event: &Value| {
        event["name"] == "speak" && event["args"]["text"].to_string().contains("Enjoy.")
    };
    call.serve(whole)
        .await
        .expect("the last words, long before the picture");
    assert!(call.called("picture").is_empty(), "the voice did not wait");
    let mut last = None;
    for _quiet_second in 0..15 {
        last = call.serve(is_final).await;
        if last.is_some() {
            break;
        }
    }
    let heard = call.called("speak").into_iter().cloned().collect();
    let last = last.expect("a final copy");
    assert_eq!(last["args"]["answer"]["state"], "done");
    (heard, last["args"]["text"].clone())
}

/// Hard rule: a picture that is late or refused changes nothing of what is heard.
#[tokio::test]
async fn a_late_or_refused_picture_leaves_the_voice_unchanged() {
    let usual = spoken("Mint in a picture", &json!(true)).await;
    assert!(usual.0.len() > 1);
    assert_eq!(spoken("Mint in a picture", &json!(false)).await, usual);
    assert_eq!(spoken("Mint in a late picture", &json!(true)).await, usual);
}

/// A typed question: the words come once, finished.
async fn typed(words: &str) -> Call {
    let mut call = open(&["answers"], true).await;
    call.answers.insert("decide", decision("plants"));
    call.say(TURN, words).await;
    call
}

#[tokio::test]
async fn a_typed_answer_is_written_once_for_the_decided_mate_and_never_voiced() {
    let mut call = typed(WORDS).await;
    // Written ahead, but nothing leaves the engine before the question is admitted.
    assert!(call.serve(|event| event["ev"] == "verdict").await.is_none());
    assert!(call.heard_nothing());
    call.admit(TURN, admission(WORDS)).await;
    let last = call.serve(is_final).await.expect("a final copy");
    assert_eq!(last["args"]["answer"]["state"], "done");
    assert_eq!(
        last["args"]["text"],
        format!("Gardener on {WORDS}. Keep it moist. Enjoy.\n")
    );
    for spoken in ["track", "speak", "voice_ahead"] {
        assert!(call.called(spoken).is_empty(), "{spoken}");
    }
    assert_eq!(call.called("decide").len(), 1);
    let asked = call.asked.lock().expect("no test panicked").clone();
    assert_eq!(asked, [("Gardener".to_owned(), WORDS.to_owned())]);
}

/// Short answer, data of the picture, longer details: the reader gets the words in this order and no data.
#[tokio::test]
async fn a_typed_answer_goes_on_after_the_data_of_its_picture() {
    let words = "Mint with details";
    let mut call = typed(words).await;
    call.admit(TURN, admission(words)).await;
    let last = call.serve(is_final).await.expect("a final copy");
    assert_eq!(last["args"]["answer"]["state"], "done");
    assert_eq!(last["args"]["answer"]["suggestion"], "How often?");
    assert_eq!(
        last["args"]["text"],
        "Keep it moist.\n\nWater it at the root.\n"
    );
    assert_eq!(
        *call.called("picture")[0],
        json!({"data": {"template": "fact", "answer": "Moist"}})
    );
    assert!(call.called("speak").is_empty());
    let copies = call.called("record");
    assert!(
        copies
            .iter()
            .all(|args| !args.to_string().contains("template"))
    );
    assert_eq!(
        copies[0]["text"], "Keep it moist.\n",
        "shown before the data is there"
    );
}

#[tokio::test]
async fn broken_data_or_a_refused_picture_costs_a_typed_answer_no_word() {
    for (words, drawn) in [("Mint, broken details", true), ("Mint with details", false)] {
        let mut call = typed(words).await;
        call.answers.insert("picture", json!(drawn));
        call.admit(TURN, admission(words)).await;
        let last = call.serve(is_final).await.expect("a final copy");
        assert_eq!(last["args"]["answer"]["state"], "done");
        assert_eq!(
            last["args"]["text"],
            "Keep it moist.\n\nWater it at the root.\n"
        );
        assert_eq!(call.called("picture").len(), usize::from(!drawn));
    }
}

#[tokio::test]
async fn a_typed_question_that_needs_more_never_reaches_the_model() {
    for (name, value) in [
        ("direct_needs_tools", json!(0.9)),
        ("needs_related_work", json!(0.9)),
        ("complexity", json!("high")),
    ] {
        let mut call = open(&["answers"], true).await;
        let mut refused = decision("plants");
        refused["extra"][name] = value;
        call.answers.insert("decide", refused);
        call.say(TURN, WORDS).await;
        assert!(!call.verdict().await, "{name}");
        assert!(call.asked.lock().expect("no test panicked").is_empty());
        assert!(call.heard_nothing());
    }
}

#[tokio::test]
async fn a_typed_answer_is_dropped_without_a_word_when_a_check_fails() {
    for (name, value) in [
        ("safe", json!(false)),
        ("message_ids", json!(["another", TURN])),
        ("record", json!(false)),
    ] {
        let mut call = typed(WORDS).await;
        call.answers.insert(name, value);
        call.admit(TURN, admission(WORDS)).await;
        assert!(!call.verdict().await, "{name}");
        assert!(name == "record" || call.called("record").is_empty());
    }
    for change in [
        json!({"special": true}),
        json!({"chat": "other"}),
        json!({"utterance": "Other words"}),
    ] {
        let mut call = typed(WORDS).await;
        let mut admission = admission(WORDS);
        for (name, value) in change.as_object().expect("one field") {
            admission[name] = value.clone();
        }
        call.admit(TURN, admission).await;
        assert!(!call.verdict().await, "{change}");
        assert!(call.heard_nothing());
    }
}

#[tokio::test]
async fn a_typed_hand_over_by_the_model_stays_silent() {
    for words in ["What is the weather", "What is the news today"] {
        let mut call = typed(words).await;
        call.admit(TURN, admission(words)).await;
        assert!(!call.verdict().await, "{words}");
        assert!(call.heard_nothing());
    }
}
