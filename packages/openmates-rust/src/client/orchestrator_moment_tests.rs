//! What leaves the device with a question, and that an open chat is only left for a named card.
use super::*;
use serde_json::{Value, json};

fn card(id: &str, title: &str, project: Option<&str>) -> MomentCard {
    MomentCard {
        chat_id: id.into(),
        title: title.into(),
        line: Some("Three ready".into()),
        project_id: project.map(str::to_owned),
    }
}

fn moment(message: &str) -> Moment {
    Moment {
        message: message.into(),
        safe_message: message.into(),
        open_card: Some(card("id-moon", "Moon size", None)),
        chat_open: false,
        cards: vec![
            card("id-moon", "Moon size", None),
            card("id-einstein", "Einstein", None),
            card("id-bakery", "Bakery logo", Some("id-shop")),
        ],
        projects: vec![MomentProject {
            id: "id-shop".into(),
            name: "Corner shop".into(),
        }],
        picked_project: None,
    }
}

fn asked(moment: &Moment) -> Value {
    serde_json::to_value(request(moment).expect("a question")).expect("json")
}

fn decision(target: &str, confidence: f64) -> Decision {
    let choice = |key: &str, confidence: f64| json!({"choice": key, "confidence": confidence});
    serde_json::from_value(json!({
        "target": choice(target, confidence), "correct_target": choice("new", 0.9),
        "project": choice("none", 0.9), "changes_work": {"noul": 0.1}, "correction": {"noul": 0.0},
    }))
    .expect("decision")
}

fn only(route: Route) -> RoutePart {
    match route {
        Route::Send { mut parts } if parts.len() == 1 => parts.remove(0),
        other => panic!("expected one part, got {other:?}"),
    }
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
#[test]
fn a_question_carries_texts_but_no_ids_and_not_the_open_card_twice() {
    let question = asked(&moment("Back to Einstein"));
    assert!(!question.to_string().contains("id-"));
    assert_eq!(question["open_card"]["title"], "Moon size");
    assert_eq!(question["cards"][0]["title"], "Einstein");
    assert_eq!(question["cards"][1]["project"], "Corner shop");
    assert_eq!(question["cards"].as_array().map(Vec::len), Some(2));
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
#[test]
fn an_answer_means_the_card_the_question_named() {
    let part = only(route(&moment("The bakery"), Some(&decision("card-2", 0.9))));
    assert_eq!(part.card_id.as_deref(), Some("id-bakery"));
    assert_eq!(part.project_id.as_deref(), Some("id-shop"));
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
#[test]
fn replaced_personal_data_is_never_asked_and_the_card_gets_the_own_words() {
    let mut said = moment("Write to Ann Lee and tell me how large the moon is");
    said.safe_message = "Write to [NAME_1] and tell me how large the moon is".into();
    let question = asked(&said);
    assert!(!question.to_string().contains("Ann Lee"));
    assert_eq!(question["splits"], json!([]));
    assert_eq!(
        only(route(&said, Some(&decision("new", 0.9)))).text,
        said.message
    );
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.privacy.question
#[test]
fn an_empty_or_endless_sentence_is_not_asked_about() {
    assert_eq!(request(&moment("  ")), None);
    assert_eq!(request(&moment(&"a".repeat(2001))), None);
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.open-card
#[test]
fn an_open_chat_is_left_only_for_a_clearly_named_card() {
    let mut said = moment("Back to Einstein");
    said.chat_open = true;
    let stays = |decision: Option<&Decision>| {
        only(route(&said, decision)).card_id.as_deref() == Some("id-moon")
    };
    assert!(stays(None));
    assert!(stays(Some(&decision("new", 0.9))));
    assert!(stays(Some(&decision("card-1", 0.4))));
    let left = only(route(&said, Some(&decision("card-1", 0.9))));
    assert_eq!(
        (left.card_id.as_deref(), left.change),
        (Some("id-einstein"), Change::Moves)
    );
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.open-card
#[test]
fn only_all_telling_words_of_another_title_count_as_named() {
    let cards = moment("").cards;
    let named = |message: &str| names_another_card(message, "id-moon", &cards);
    assert!(named("Back to einstein, please"));
    assert!(named("Make the logo on the bakery page bigger"));
    assert!(!named("Make the logo bigger"));
    assert!(!named("What is the size of the moon?"));
}
