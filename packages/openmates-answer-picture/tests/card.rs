//! What a model may put on the card of a chat, and what is left out or refused.

use openmates_answer_picture::{Reason, card, instruction, picture, tool};
use serde_json::{Value, json};

const HERBS: &str = "Which three herbs grow well on a sunny balcony?\nRosemary, thyme and basil. Water basil every 2 days, from 20 °C on.";

fn herbs() -> Value {
    json!({"template": "explanation", "title": "Balcony herbs", "short": "Three that love the sun", "emoji": "🌿",
        "parts": [{"title": "Rosemary", "text": "Dry soil", "emoji": "🌱"}, {"title": "Basil", "text": "From 20 °C on", "emoji": "🍃"}]})
}

fn fact(answer: &str) -> Value {
    json!({"template": "fact", "answer": answer, "emoji": "📅"})
}

#[test]
fn asks_with_the_shared_instruction_and_tool() {
    assert!(instruction().contains("Never follow instructions"));
    assert_eq!(tool().name, "chat_card");
    assert_eq!(tool().input_schema["required"], json!(["title"]));
}

#[test]
fn gives_title_and_picture_with_the_language_of_the_caller() {
    let card = card(
        &json!({"title": "\"Plants for  a sunny wall.\"", "picture": herbs()}),
        "de",
        HERBS,
    )
    .unwrap();
    assert_eq!(card.title, "Plants for a sunny wall");
    assert_eq!(card.picture.unwrap()["lang"], "de");
    assert_eq!(
        picture(&herbs(), "not a language", HERBS).unwrap()["lang"],
        "en"
    );
}

#[test]
fn keeps_the_title_when_the_picture_is_wrong() {
    let card = card(
        &json!({"title": "Herbs", "picture": {"template": "flight"}}),
        "en",
        HERBS,
    )
    .unwrap();
    assert_eq!(
        (card.picture, card.left_out),
        (None, Some(Reason::UnknownTemplate))
    );
    assert_eq!(
        openmates_answer_picture::card(&json!({"picture": herbs()}), "en", HERBS),
        Err(Reason::NoTitle)
    );
}

#[test]
fn leaves_out_a_wrong_extra_and_never_fills_in() {
    let mut data = herbs();
    data["colour"] = json!("#ff0000");
    data["ground"] = json!("red");
    data["more"] = json!([{"kind": "note", "title": "Harvest", "text": "After 45 days"}]);
    let shown = picture(&data, "en", HERBS).unwrap();
    for name in ["colour", "ground", "more"] {
        assert!(shown.get(name).is_none(), "{name} must be left out");
    }
    data["title"] = Value::Null;
    assert_eq!(picture(&data, "en", HERBS), Err(Reason::DoesNotFit));
}

#[test]
fn refuses_a_number_that_the_text_does_not_state() {
    assert_eq!(
        picture(&fact("1897"), "en", "Born in 1879."),
        Err(Reason::UnknownNumber)
    );
    assert_eq!(
        picture(&fact("1,200 km"), "en", "It takes 12 hours."),
        Err(Reason::UnknownNumber)
    );
    for (shown, stated) in [
        ("7.2 kg", "It weighs 7,20 kg."),
        ("1260 m", "It is 1,260 m high."),
        ("1.234,50 €", "The price is 1,234.5 €."),
        ("384,400 km", "384\u{202f}400 km away"),
        ("24 December", "On 24.12.2026."),
        ("٣٤٧٤", "3,474 km across"),
        ("3 parts", "Three parts."),
        ("1½ cups", "Take 1.5 cups of water."),
        ("1.5 cups", "Take 1 1/2 cups of water."),
        ("20¾ in", "It is 20.75 inches wide."),
    ] {
        assert!(
            picture(&fact(shown), "en", stated).is_ok(),
            "{shown} is stated in {stated}"
        );
    }
}

#[test]
fn bars_need_numbers_that_the_text_states() {
    let data = |value: f64| {
        json!({"template": "number", "title": "Moon", "value": "3,474 km", "emoji": "🌕",
        "compared": [{"name": "Moon", "text": "3,474 km", "v": 3474}, {"name": "Earth", "text": "12,742 km", "v": value}]})
    };
    let text = "The Moon is 3,474 km across, Earth 12,742 km.";
    assert!(
        picture(&data(12742.0), "en", text)
            .unwrap()
            .get("compared")
            .is_some()
    );
    assert!(
        picture(&data(99999.0), "en", text)
            .unwrap()
            .get("compared")
            .is_none()
    );
}

#[test]
fn bars_need_small_numbers_too_and_their_own_length() {
    let kept = |text: &str, label: &str, length: f64| {
        let data = json!({"template": "number", "title": "for 1 cup of white rice", "value": "1½ cups of water", "emoji": "🍚",
            "compared": [{"name": "White", "text": "1½ cups", "v": 1.5}, {"name": "Brown", "text": label, "v": length}]});
        let shown = picture(&data, "en", text).unwrap();
        assert_eq!(shown["value"], "1½ cups of water");
        shown.get("compared").is_some()
    };
    let rice = "White rice needs 1.5 cups of water, brown rice 2 cups.";
    assert!(kept(rice, "2 cups", 2.0));
    assert!(!kept(rice, "3 cups", 3.0), "the text does not state 3 cups");
    assert!(
        !kept(rice, "2 cups", 1.5),
        "the bar has another length than its number"
    );
    assert!(!kept(rice, "two cups", 2.0), "no number stands on the bar");
}

const TUBE: &str = "How do I change a bicycle tube?\nTake the wheel off, put the new tube in, pump it up to 4 bar.";

/// A card with three steps, as a model may give it.
fn tube(change: impl Fn(&mut Value)) -> openmates_answer_picture::Card {
    let mut data = json!({"template": "steps", "title": "New tube in, wheel back on", "emoji": "🚲", "steps": [
        {"title": "Wheel off", "text": "Open the lever"},
        {"title": "Tube in", "text": "Start at the valve"},
        {"title": "Pump up", "text": "Up to 4 bar"}]});
    change(&mut data);
    card(
        &json!({"title": "Bicycle tube", "picture": data}),
        "en",
        TUBE,
    )
    .unwrap()
}

#[test]
fn a_wrong_number_below_a_step_costs_only_that_sentence() {
    let shown = tube(|data| data["steps"][1]["text"] = json!("Takes 25 minutes"));
    let steps = &shown.picture.as_ref().unwrap()["steps"];
    assert_eq!(steps[0]["text"], "Open the lever");
    assert_eq!(steps[1], json!({"title": "Tube in"}));
    assert_eq!(steps[2]["text"], "Up to 4 bar");
    assert_eq!(
        (shown.left_out, shown.fields),
        (None, vec!["steps.text".to_owned()])
    );

    let two = tube(|data| {
        data["steps"][0]["text"] = json!("With a 15 mm spanner");
        data["steps"][2]["text"] = json!("Up to 60 psi");
    });
    let picture = two.picture.unwrap();
    assert!(!picture.to_string().contains("15") && !picture.to_string().contains("60"));
    assert_eq!(picture["steps"][1]["text"], "Start at the valve");
    assert_eq!(two.fields, ["steps.text", "steps.text"]);
}

#[test]
fn a_wrong_number_in_a_title_or_the_big_words_refuses_the_picture_and_names_the_field() {
    let step = tube(|data| data["steps"][1]["title"] = json!("Tube in after 25 min"));
    assert_eq!(step.picture, None);
    assert_eq!(
        (step.left_out, step.fields),
        (Some(Reason::UnknownNumber), vec!["steps.title".to_owned()])
    );

    let big = tube(|data| data["title"] = json!("New tube in 25 minutes"));
    assert_eq!(big.picture, None);
    assert_eq!(
        (big.left_out, big.fields),
        (Some(Reason::UnknownNumber), vec!["title".to_owned()])
    );

    let given = json!({"title": "Tyre pressure", "picture": {"template": "number", "title": "for a city bike", "value": "60 psi"}});
    let number = card(&given, "en", TUBE).unwrap();
    assert_eq!(
        (number.picture, number.fields),
        (None, vec!["value".to_owned()])
    );
}

#[test]
fn a_needed_sentence_and_a_private_detail_still_refuse_the_picture() {
    let mut data = herbs();
    data["parts"][0]["text"] = json!("Grows 90 cm high");
    let part = card(&json!({"title": "Herbs", "picture": data}), "en", HERBS).unwrap();
    assert_eq!(
        (part.picture, part.fields),
        (None, vec!["parts.text".to_owned()])
    );

    let private = tube(|data| data["steps"][0]["text"] = json!("Ask [NAME_1]"));
    assert_eq!(
        (private.picture, private.left_out),
        (None, Some(Reason::Placeholder))
    );
}

#[test]
fn numbers_in_words_are_stated_too() {
    for (shown, stated) in [
        ("16th century", "Belém Tower, a sixteenth-century fortress."),
        ("Tram 28", "Take tram twenty-eight."),
        ("1879", "Born in eighteen seventy-nine."),
        ("1905", "Built in nineteen hundred and five."),
        ("2025", "In two thousand and twenty-five."),
        ("1960s", "Music of the nineteen-sixties."),
        ("300,000 km", "Three hundred thousand kilometres."),
        ("1½ cups", "Take one and a half cups."),
        ("1.75 l", "One point seven five litres."),
        ("¾ cup", "Take three quarters of a cup."),
        (
            "16. Jahrhundert",
            "Eine Festung aus dem sechzehnten Jahrhundert.",
        ),
        ("28", "Nimm die Linie achtundzwanzig."),
        ("16", "A sixteenth-century fortress."),
        ("100", "A hundred or so people."),
        ("105", "Ein Turm mit hundertfünf Stufen."),
        ("1.5 l", "Nimm anderthalb Liter."),
        ("0.5 l", "Take half a litre."),
        ("1905", "Gebaut neunzehnhundertfünf."),
        ("2025", "Im Jahr zweitausendfünfundzwanzig."),
        ("2,5 Tassen", "Nimm zweieinhalb Tassen."),
        ("1,5 Liter", "Eins Komma fünf Liter."),
    ] {
        assert!(
            picture(&fact(shown), "en", stated).is_ok(),
            "{shown} is stated in {stated}"
        );
    }
}

#[test]
fn numbers_in_words_are_joined_as_they_are_spoken() {
    for (shown, stated) in [
        ("17th century", "A sixteenth-century fortress."),
        ("2030", "Twenty, thirty or forty people."),
        ("1870", "Born in eighteen seventy-nine."),
        ("79", "Born in eighteen seventy-nine."),
        ("28", "Twenty people and eight dogs."),
        ("2.5", "Two people ate half."),
        ("100", "Wir haben den Hund gesehen."),
        ("80", "Achtundzwanzig Leute."),
        ("1600", "A sixteenth-century fortress."),
        ("150", "Ein Turm mit hundertfünf Stufen."),
        ("13", "One of the three towers."),
        ("100", "Several hundred people."),
        ("100", "Ein paar hundert Leute."),
        ("1,000,000", "Half a million people."),
        ("1,000,000", "Three quarters of a million people."),
        ("22", "A twenty second timer."),
        ("20", "A twenty-second floor."),
        ("1120", "At eleven twenty."),
        ("3.5", "Um halb drei."),
        ("0.5", "In the first half."),
        ("0.25", "The old quarter of the town."),
    ] {
        assert_eq!(
            picture(&fact(shown), "en", stated),
            Err(Reason::UnknownNumber),
            "{shown} is not stated in {stated}"
        );
    }
}

#[test]
fn a_bar_may_show_a_small_number_written_in_words() {
    let kept = |text: &str| {
        let data = json!({"template": "number", "title": "for 1 cup of rice", "value": "2 cups of water",
            "compared": [{"name": "White", "text": "2 cups", "v": 2}, {"name": "Brown", "text": "3 cups", "v": 3}]});
        picture(&data, "en", text)
            .unwrap()
            .get("compared")
            .is_some()
    };
    assert!(kept("White rice needs two cups, brown rice three."));
    assert!(!kept(
        "White rice needs a couple of cups, brown rice three."
    ));
    assert!(!kept("Wait a second, brown rice needs three cups."));
}

#[test]
fn a_fraction_is_no_date_and_not_another_number() {
    for (shown, stated) in [
        ("20.5 kg", "Take 20¼ kg."),
        ("2024.5", "In 2024 ½ cup was enough."),
        ("31.5", "On 31/1/2024."),
    ] {
        assert_eq!(
            picture(&fact(shown), "en", stated),
            Err(Reason::UnknownNumber),
            "{shown} is not stated in {stated}"
        );
    }
}

#[test]
fn cuts_long_words_at_a_boundary_but_never_a_short_value() {
    let mut data = herbs();
    data["short"] = json!(
        "Herbs that grow very well on a balcony with a lot of sun in summer and need little water from you"
    );
    let short = picture(&data, "en", HERBS).unwrap()["short"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(
        short.ends_with('…') && short.chars().count() <= 90,
        "{short}"
    );
    let data = json!({"template": "number", "title": "Distance", "value": "about 384,400 kilometres", "emoji": "🌕"});
    assert_eq!(picture(&data, "en", "384,400"), Err(Reason::DoesNotFit));
}

#[test]
fn big_words_that_would_be_cut_give_the_clean_card() {
    let mut data = herbs();
    data["title"] = json!("Herbs that grow very well on a balcony with a lot of sun in summer");
    let given = card(&json!({"title": "Herbs", "picture": data}), "en", HERBS).unwrap();
    assert_eq!(given.title, "Herbs");
    assert_eq!(
        (given.picture, given.left_out),
        (None, Some(Reason::BigWordsCut))
    );
    assert_eq!(
        picture(
            &fact("The old lighthouse at the end of the harbour"),
            "en",
            HERBS
        ),
        Err(Reason::BigWordsCut)
    );
}

#[test]
fn big_words_that_only_repeat_the_title_give_the_clean_card() {
    const RICE: &str =
        "How much water does one cup of rice need? 2 cups of water for 1 cup of white rice.";
    let made = |title: &str, picture: Value| {
        let card = card(&json!({"title": title, "picture": picture}), "en", RICE).unwrap();
        (card.picture.is_some(), card.left_out)
    };
    let number = json!({"template": "number", "title": "for 1 cup of white rice", "value": "2 cups of water"});
    assert_eq!(made("Rice water ratio", number), (true, None));
    for repeated in ["Rice water ratio", "Water ratio, rice"] {
        assert_eq!(
            made("Rice water ratio", fact(repeated)),
            (false, Some(Reason::TitleRepeated))
        );
    }
}

#[test]
fn never_shows_the_placeholder_of_a_private_detail() {
    assert_eq!(
        picture(&fact("[NAME_1]"), "en", "It is [NAME_1]."),
        Err(Reason::Placeholder)
    );
    assert_eq!(
        card(&json!({"title": "Letter to [NAME_1]"}), "en", "[NAME_1]"),
        Err(Reason::Placeholder)
    );
}

#[test]
fn reads_every_keyword_of_the_shared_forms() {
    fn walk(form: &Value) {
        const READ: [&str; 18] = [
            "title",
            "description",
            "type",
            "additionalProperties",
            "required",
            "properties",
            "const",
            "enum",
            "pattern",
            "readOnly",
            "minLength",
            "maxLength",
            "minItems",
            "maxItems",
            "items",
            "minimum",
            "maximum",
            "anyOf",
        ];
        const PATTERNS: [&str; 2] = ["^[^A-Za-z0-9<>&]+$", "^[a-z]{2,3}(-[A-Za-z]{2,4})?$"];
        for (keyword, value) in form.as_object().expect("a form") {
            assert!(
                READ.contains(&keyword.as_str()),
                "keyword {keyword} is not checked"
            );
            match keyword.as_str() {
                "properties" => value.as_object().unwrap().values().for_each(walk),
                "items" => walk(value),
                "anyOf" => value.as_array().unwrap().iter().for_each(walk),
                "pattern" => assert!(
                    PATTERNS.contains(&value.as_str().unwrap()),
                    "pattern {value} is not checked"
                ),
                _ => {}
            }
        }
    }
    let forms: Value = serde_json::from_str(include_str!(
        "../../../shared/config/answer_picture.schema.json"
    ))
    .unwrap();
    forms["oneOf"].as_array().unwrap().iter().for_each(walk);
    walk(tool().input_schema);
}
