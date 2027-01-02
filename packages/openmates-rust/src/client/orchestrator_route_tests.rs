//! Routing policy: which card a sentence goes to, and that a guess never writes into one.
use super::*;

fn choice(choice: &str, confidence: f64) -> Choice {
    Choice {
        choice: choice.into(),
        confidence,
        probabilities: BTreeMap::new(),
    }
}

fn decision(target: &str, confidence: f64) -> Decision {
    Decision {
        target: choice(target, confidence),
        correct_target: choice("none", 0.9),
        project: choice("none", 0.9),
        changes_work: Noul { noul: 0.0 },
        correction: Noul { noul: 0.0 },
        amends: None,
        split: None,
        halves: BTreeMap::new(),
    }
}

fn card(id: &str, project: Option<&str>) -> RouteCard {
    RouteCard {
        chat_id: id.into(),
        project_id: project.map(str::to_owned),
        named: true,
    }
}

fn context(message: &str) -> RouteContext {
    RouteContext {
        message: message.into(),
        open_card: Some(card("moon", None)),
        cards: vec![card("einstein", None), card("bakery", Some("shop"))],
        projects: vec!["shop".into(), "house".into()],
        picked_project: None,
        names_others: false,
    }
}

fn parts(route: Route) -> Vec<RoutePart> {
    match route {
        Route::Send { parts } => parts,
        Route::Ask { .. } => panic!("expected parts, got a question"),
    }
}

fn asks(route: Route) -> Vec<String> {
    match route {
        Route::Ask { candidates } => candidates,
        Route::Send { parts } => panic!("expected a question, got {parts:?}"),
    }
}

fn only(route: Route) -> RoutePart {
    let mut parts = parts(route);
    assert_eq!(parts.len(), 1);
    parts.remove(0)
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
#[test]
fn a_follow_up_stays_in_the_open_card() {
    let part = only(resolve(
        &context("How far away is it?"),
        Some(&decision("current", 0.9)),
    ));
    assert_eq!(
        (part.card_id.as_deref(), part.change),
        (Some("moon"), Change::Stays)
    );
    assert_eq!(part.text, "How far away is it?");
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
#[test]
fn an_earlier_subject_moves_its_card_and_project_to_now() {
    let part = only(resolve(
        &context("Make the logo bigger"),
        Some(&decision("card-2", 0.9)),
    ));
    assert_eq!(
        (part.card_id.as_deref(), part.change),
        (Some("bakery"), Change::Moves)
    );
    assert_eq!(part.project_id.as_deref(), Some("shop"));
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
#[test]
fn a_named_earlier_card_wins_over_a_new_one() {
    let mut back = decision("new", 0.7);
    back.correct_target = choice("card-1", 0.65);
    let part = only(resolve(
        &context("Einstein again, had he children?"),
        Some(&back),
    ));
    assert_eq!(part.card_id.as_deref(), Some("einstein"));
    assert_eq!(part.change, Change::Moves);

    // Hardly named: a new card, which is easy to correct.
    back.correct_target = choice("card-1", 0.55);
    let part = only(resolve(&context("Who else won it?"), Some(&back)));
    assert_eq!(part.target, Target::New);

    // The open card and the conversation itself keep what is theirs.
    for (target, expected) in [
        ("current", Target::Card),
        ("conversation", Target::Conversation),
    ] {
        let mut own = decision(target, 0.9);
        own.correct_target = choice("card-1", 0.9);
        let part = only(resolve(&context("And his wife?"), Some(&own)));
        assert_eq!(part.target, expected);
        assert_ne!(part.card_id.as_deref(), Some("einstein"));
    }
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn a_card_whose_title_was_not_said_is_no_named_card() {
    let mut who = decision("new", 0.6);
    who.correct_target = choice("card-1", 0.95);
    let mut other = context("Who was Marie Curie?");
    other.cards[0].named = false;
    assert_eq!(only(resolve(&other, Some(&who))).target, Target::New);
    who.changes_work.noul = 0.9;
    asks(resolve(&other, Some(&who)));
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn a_sentence_that_hardly_follows_up_leaves_the_open_card() {
    let mut weak = decision("current", 0.55);
    let weather = context("What will the weather be like tomorrow?");
    assert_eq!(only(resolve(&weather, Some(&weak))).target, Target::New);
    weak.changes_work.noul = 0.9;
    asks(resolve(&context("Make it modern"), Some(&weak)));
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes,conversation-routing.target.amends-last
#[test]
fn a_sentence_about_someone_else_leaves_the_open_card_unless_it_changes_the_request() {
    let mut paris = context("How many people live in Paris?");
    paris.names_others = true;
    let mut stays = decision("current", 0.95);
    assert_eq!(only(resolve(&paris, Some(&stays))).target, Target::New);
    stays.amends = Some(Noul { noul: 0.9 });
    let part = only(resolve(&paris, Some(&stays)));
    assert_eq!(part.card_id.as_deref(), Some("moon"));
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn changing_a_named_card_needs_more_than_naming_it() {
    let mut change = decision("new", 0.6);
    change.changes_work = Noul { noul: 0.9 };
    change.correct_target = choice("card-2", 0.85);
    let part = only(resolve(
        &context("Make the bakery logo blue"),
        Some(&change),
    ));
    assert_eq!(part.card_id.as_deref(), Some("bakery"));

    change.correct_target = choice("card-2", 0.7);
    asks(resolve(
        &context("Make the bakery thing modern"),
        Some(&change),
    ));
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn a_guess_never_writes_into_another_card() {
    let mut guess = decision("card-2", 0.4);
    assert_eq!(
        only(resolve(&context("Something"), Some(&guess))).target,
        Target::New
    );
    guess.changes_work.noul = 0.9;
    assert_eq!(
        asks(resolve(&context("Make it bigger"), Some(&guess))),
        ["bakery"]
    );
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn changing_another_card_needs_more_certainty_than_opening_it() {
    let mut likely = decision("card-2", 0.65);
    let opened = only(resolve(&context("Back to the bakery"), Some(&likely)));
    assert_eq!(opened.card_id.as_deref(), Some("bakery"));
    likely.changes_work.noul = 0.9;
    let change = context("The bakery one should look modern");
    assert_eq!(asks(resolve(&change, Some(&likely))), ["bakery"]);
    likely.target.confidence = 0.75;
    let changed = only(resolve(&change, Some(&likely)));
    assert_eq!(changed.card_id.as_deref(), Some("bakery"));
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn an_unclear_sentence_asks_only_when_work_would_change() {
    let mut unclear = decision("unclear", 0.9);
    assert_eq!(
        only(resolve(&context("Hm"), Some(&unclear))).target,
        Target::New
    );
    unclear.changes_work.noul = 0.9;
    assert!(asks(resolve(&context("Make it blue"), Some(&unclear))).is_empty());
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn a_question_names_the_two_likeliest_cards_and_nothing_else() {
    let mut unclear = decision("unclear", 0.4);
    unclear.changes_work.noul = 0.9;
    unclear.target.probabilities = [
        ("unclear", 0.4),
        ("card-2", 0.25),
        ("current", 0.2),
        ("card-1", 0.11),
        ("card-9", 0.3),
        ("new", 0.35),
    ]
    .map(|(key, sure)| (key.to_owned(), sure))
    .into();
    let blue = context("Make it blue");
    assert_eq!(asks(resolve(&blue, Some(&unclear))), ["bakery", "moon"]);
    unclear.target.probabilities.insert("card-2".into(), 0.05);
    assert_eq!(asks(resolve(&blue, Some(&unclear))), ["moon", "einstein"]);
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.amends-last
#[test]
fn a_changed_request_stays_with_the_request_it_changes() {
    let people = context("No, for four people");
    let mut amend = decision("new", 0.9);
    amend.amends = Some(Noul { noul: 0.8 });
    amend.changes_work.noul = 0.9;
    // The model may take the "no" for a wrong card, too.
    amend.correction.noul = 0.75;
    let part = only(resolve(&people, Some(&amend)));
    assert_eq!(
        (part.card_id.as_deref(), part.change, part.text.as_str()),
        (Some("moon"), Change::Stays, "No, for four people")
    );
    amend.target = choice("unclear", 0.9);
    let part = only(resolve(&people, Some(&amend)));
    assert_eq!(part.card_id.as_deref(), Some("moon"));
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.amends-last
#[test]
fn a_changed_request_never_overrules_a_named_card_or_a_wrong_card() {
    let mut amend = decision("card-2", 0.9);
    amend.amends = Some(Noul { noul: 0.8 });
    let part = only(resolve(&context("The logo in blue, please"), Some(&amend)));
    assert_eq!(part.card_id.as_deref(), Some("bakery"));

    amend.target = choice("current", 0.9);
    amend.correct_target = choice("card-1", 0.9);
    amend.correction.noul = 0.75;
    let part = only(resolve(&context("No, for Einstein"), Some(&amend)));
    assert_eq!(
        (part.card_id.as_deref(), part.change),
        (Some("einstein"), Change::Corrected)
    );

    let mut first = context("No, for four people");
    first.open_card = None;
    let mut alone = decision("new", 0.9);
    alone.amends = Some(Noul { noul: 0.9 });
    assert_eq!(only(resolve(&first, Some(&alone))).target, Target::New);
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn an_option_that_does_not_exist_is_never_a_card() {
    for key in ["card-0", "card-3", "card-x", "card-", "", "bakery"] {
        let part = only(resolve(&context("Hello there"), Some(&decision(key, 1.0))));
        assert_eq!(part.target, Target::New, "{key}");
    }
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.project.default
#[test]
fn new_work_uses_the_named_project_then_the_picked_one() {
    let mut context = context("Compare insulation");
    context.picked_project = Some("shop".into());
    let mut new = decision("new", 0.9);
    assert_eq!(
        only(resolve(&context, Some(&new))).project_id.as_deref(),
        Some("shop")
    );
    new.project = choice("project-2", 0.8);
    assert_eq!(
        only(resolve(&context, Some(&new))).project_id.as_deref(),
        Some("house")
    );
    new.project = choice("general", 0.9);
    assert_eq!(only(resolve(&context, Some(&new))).project_id, None);
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
#[test]
fn a_correction_goes_to_the_named_card_or_a_new_one() {
    let mut fix = decision("card-1", 0.9);
    fix.correction.noul = 0.9;
    let part = only(resolve(&context("No, that was about Einstein"), Some(&fix)));
    assert_eq!(
        (part.card_id.as_deref(), part.change),
        (Some("einstein"), Change::Corrected)
    );
    fix.target = choice("current", 0.9);
    fix.correct_target = choice("card-2", 0.9);
    let part = only(resolve(&context("No, the bakery"), Some(&fix)));
    assert_eq!(part.card_id.as_deref(), Some("bakery"));
    fix.correct_target = choice("none", 0.9);
    let part = only(resolve(&context("No, something else"), Some(&fix)));
    assert_eq!((part.target, part.change), (Target::New, Change::Corrected));
}

fn two(message: &str, first: Choice, second: Choice, sure: f64) -> Route {
    let mut both = decision("current", 0.9);
    both.split = Some(choice("split-1", sure));
    both.halves = [
        ("first-split-1".into(), first),
        ("second-split-1".into(), second),
    ]
    .into();
    resolve(&context(message), Some(&both))
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.two-requests
#[test]
fn two_requests_go_to_two_cards_in_the_words_that_were_said() {
    let sentence = "Mach das Logo größer und wie groß ist Köln?";
    let parts = parts(two(
        sentence,
        choice("card-2", 0.9),
        choice("new", 0.9),
        0.9,
    ));
    let texts: Vec<_> = parts.iter().map(|part| part.text.as_str()).collect();
    assert_eq!(texts, ["Mach das Logo größer", "wie groß ist Köln?"]);
    assert_eq!(parts[0].card_id.as_deref(), Some("bakery"));
    assert_eq!(parts[1].target, Target::New);
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.two-requests
#[test]
fn a_sentence_stays_whole_when_the_split_is_unsure_or_both_halves_share_a_card() {
    let sentence = "Make it bigger and paint it blue";
    let unsure = two(sentence, choice("card-2", 0.9), choice("new", 0.9), 0.5);
    assert_eq!(only(unsure).text, sentence);
    let same = two(sentence, choice("card-2", 0.9), choice("card-2", 0.9), 0.9);
    assert_eq!(only(same).text, sentence);
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.belongs
#[test]
fn thanks_before_a_request_needs_no_card() {
    let route = two(
        "Thank you, how large is Mars?",
        choice("conversation", 0.9),
        choice("new", 0.9),
        0.9,
    );
    assert_eq!(only(route).text, "how large is Mars?");
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn without_a_decision_only_a_clear_follow_up_stays() {
    let stays = only(resolve(&context("Wann wurde er geboren?"), None));
    assert_eq!(stays.card_id.as_deref(), Some("moon"));
    for sentence in [
        "Is it better to run early?",
        "Who was Newton, and when did he live?",
    ] {
        assert_eq!(
            only(resolve(&context(sentence), None)).target,
            Target::New,
            "{sentence}"
        );
    }
    let mut empty = context("When was he born?");
    empty.open_card = None;
    assert_eq!(only(resolve(&empty, None)).target, Target::New);
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.two-requests
#[test]
fn split_points_ignore_numbers_and_single_words() {
    assert!(split_points("Is 3.5 more than 2,1?").is_empty());
    assert!(split_points("Salt and pepper").is_empty());
    assert!(split_points("Yes, please").is_empty());
    assert_eq!(
        split_points("one two, one two, one two, one two, one two").len(),
        MAX_SPLITS
    );
}

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.no-guess-writes
#[test]
fn reads_the_models_raw_answers_and_refuses_misshapen_ones() {
    let mut raw = serde_json::json!({
        "target": {"type": "choice", "choice": "new", "confidence": 0.8, "probabilities": {"new": 0.8}},
        "correct_target": {"type": "choice", "choice": "new", "confidence": 1.0},
        "project": {"type": "choice", "choice": "none", "confidence": 1.0},
        "changes_work": {"type": "noul", "noul": 0.1}, "correction": {"type": "noul", "noul": 0.0},
    });
    let decision: Decision = serde_json::from_value(raw.clone()).expect("valid fixture");
    assert!(decision.split.is_none() && decision.halves.is_empty());
    assert_eq!(decision.target.probabilities["new"], 0.8);
    assert!(decision.amends.is_none());
    raw["amends"] = serde_json::json!({"type": "noul", "noul": 0.4});
    raw["first-split-1"] = raw["target"].clone();
    let decision: Decision = serde_json::from_value(raw.clone()).expect("valid fixture");
    assert_eq!(decision.halves["first-split-1"].choice, "new");
    assert_eq!(decision.amends, Some(Noul { noul: 0.4 }));
    raw["target"] = serde_json::json!({"noul": 1.0});
    assert!(serde_json::from_value::<Decision>(raw).is_err());
}
