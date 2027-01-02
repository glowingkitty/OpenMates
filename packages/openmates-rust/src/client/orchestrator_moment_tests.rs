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
        hidden: Vec::new(),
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
fn hidden(stand_in: &str, original: &str) -> Hidden {
    Hidden {
        stand_in: stand_in.into(),
        original: original.into(),
    }
}

/// The check found the name in two titles, numbered it twice and missed it in the sentence.
#[test]
fn a_name_hidden_once_is_hidden_everywhere_behind_the_same_stand_in() {
    let mut said = moment("Back to Einstein, and Einsteins prize");
    said.cards = vec![
        card("id-life", "[NAME_1] [NAME_2]", None),
        card("id-prize", "[NAME_3] and the prize", Some("id-shop")),
    ];
    said.projects[0].name = "About Einstein".into();
    said.hidden = vec![
        hidden("[NAME_1]", "Albert"),
        hidden("[NAME_2]", "Einstein"),
        hidden("[NAME_3]", "Einstein"),
    ];
    let question = asked(&said);
    assert_eq!(
        question["sentence"],
        "Back to [NAME_2], and [NAME_2]s prize"
    );
    assert_eq!(question["cards"][0]["title"], "[NAME_1] [NAME_2]");
    assert_eq!(question["cards"][1]["title"], "[NAME_2] and the prize");
    assert_eq!(question["projects"], json!(["About [NAME_2]"]));
    assert!(!question.to_string().contains("Einstein"));
    assert!(!format!("{said:?}").contains("Albert"));
    // The card still gets the person's own words.
    let part = only(route(&said, Some(&decision("card-1", 0.9))));
    assert_eq!(part.text, "Back to Einstein, and Einsteins prize");
}

/// Ann Miller's and Tom Miller's cards, as the device knows them.
fn two_millers(message: &str) -> Moment {
    let mut said = moment(message);
    said.cards = vec![
        card("id-ann", "Birthday of Ann Miller", None),
        card("id-tom", "Invoice for Tom Miller", None),
    ];
    said.hidden = vec![
        hidden("[NAME_1]", "Ann"),
        hidden("[NAME_2]", "Miller"),
        hidden("[NAME_3]", "Tom"),
        hidden("[NAME_4]", "Miller"),
    ];
    said
}

#[test]
fn a_name_that_fits_two_cards_is_asked_and_never_guessed() {
    let to =
        |message: &str, target: &str| route(&two_millers(message), Some(&decision(target, 0.95)));
    assert_eq!(
        to("Back to Miller", "card-1"),
        Route::Ask {
            candidates: vec!["id-ann".into(), "id-tom".into()]
        }
    );
    // The first name or another word of the title settles it.
    assert_eq!(
        only(to("Back to Ann Miller", "card-1")).card_id.as_deref(),
        Some("id-ann")
    );
    assert_eq!(
        only(to("Send the invoice to Miller", "card-2"))
            .card_id
            .as_deref(),
        Some("id-tom")
    );
    // The decision took the wrong one of the two.
    assert!(matches!(
        to("Back to Tom Miller", "card-1"),
        Route::Ask { .. }
    ));
    // A card that no name leads to is left to the decision.
    assert_eq!(
        only(to("How far is it?", "current")).card_id.as_deref(),
        Some("id-moon")
    );
}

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

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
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

#[test]
fn only_all_telling_words_of_another_title_count_as_named() {
    let cards = moment("").cards;
    let named = |message: &str| names_another_card(message, "id-moon", &cards);
    assert!(named("Back to einstein, please"));
    assert!(named("Make the logo on the bakery page bigger"));
    assert!(!named("Make the logo bigger"));
    assert!(!named("What is the size of the moon?"));
}

/// One invented sentence as it left the device, with the real decision model's answers, recorded
/// by the second test of `real-inference-timeline-route.spec.ts`. Titles stand for chat ids.
#[derive(serde::Deserialize)]
struct Measured {
    open: Option<String>,
    say: String,
    want: String,
    card: Option<String>,
    cards: Vec<String>,
    /// What the device's own check found in these texts.
    #[serde(default)]
    hidden: Vec<Hidden>,
    /// The question that was put to the decision model.
    #[serde(default)]
    asked: Value,
    answers: Decision,
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs,conversation-routing.target.no-guess-writes,conversation-routing.target.amends-last,conversation-routing.privacy.question
#[test]
fn recorded_sentences_reach_their_card_and_never_a_wrong_one() {
    let all: Vec<Measured> = serde_json::from_str(include_str!("orchestrator_route_measured.json"))
        .expect("recorded answers");
    let (mut missed, mut wrong) = (Vec::new(), Vec::new());
    for said in &all {
        let titled = |title: &String| MomentCard {
            line: None,
            ..card(title, title, None)
        };
        let moment = Moment {
            message: said.say.clone(),
            safe_message: said.say.clone(),
            open_card: said.open.as_ref().map(titled),
            chat_open: false,
            cards: said.cards.iter().map(titled).collect(),
            projects: Vec::new(),
            picked_project: None,
            hidden: said.hidden.clone(),
        };
        if !said.asked.is_null() {
            let core = asked(&moment);
            for part in ["sentence", "open_card", "cards"] {
                assert_eq!(
                    said.asked[part], core[part],
                    "{:?} was asked otherwise",
                    said.say
                );
            }
        }
        let wanted = match said.want.as_str() {
            "card" | "corrected" => said.card.as_deref(),
            "current" | "amends" => said.open.as_deref(),
            _ => None,
        };
        let (right, reached) = match route(&moment, Some(&said.answers)) {
            Route::Ask { .. } => (said.want == "ask", None),
            Route::Send { parts } => {
                let part = &parts[0];
                let kind = match said.want.as_str() {
                    "new" => part.target == Target::New,
                    "conversation" => part.target == Target::Conversation,
                    "corrected" => part.change == Change::Corrected,
                    "ask" => false,
                    _ => part.target == Target::Card && part.change != Change::Corrected,
                };
                let reached = part.card_id.clone();
                (kind && reached.as_deref() == wanted, reached)
            }
        };
        if !right {
            missed.push(&said.say);
            if reached.is_some() {
                wrong.push((&said.say, reached));
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "in a wrong existing card: {wrong:?}, missed: {missed:?}"
    );
    // A miss is a needless new card or question. With names hidden the model recognises less.
    assert!(
        missed.len() <= all.len() / 7,
        "{} of {} missed: {missed:?}",
        missed.len(),
        all.len()
    );
}
