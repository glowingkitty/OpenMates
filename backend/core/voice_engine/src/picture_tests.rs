use super::*;
use crate::protocol::Usage;
use serde_json::json;

/// Every letter arrives alone, which is the hardest case for a held-back line.
fn read(answer: &str) -> (String, bool, Option<Value>) {
    read_as(false, answer)
}

fn read_as(typed: bool, answer: &str) -> (String, bool, Option<Value>) {
    let mut picture = Picture::new(typed);
    let mut text = String::new();
    for letter in answer.chars() {
        text += &picture.push(letter.encode_utf8(&mut [0; 4]));
        assert!(!text.contains("answer_picture"));
    }
    let begun = picture.begun();
    let (rest, data) = picture.finish();
    (text + &rest, begun, data)
}

#[test]
fn the_instruction_names_this_block() {
    assert!(openmates_answer_picture::instruction_after_answer().contains(BLOCK));
    assert!(openmates_answer_picture::instruction_in_answer().contains(BLOCK));
}

#[test]
fn the_data_never_reaches_the_answer() {
    let (text, begun, data) = read("Lisbon.\n```answer_picture\n{\"answer\":\"Lisbon\"}\n```\n");
    assert_eq!((text.trim_end(), begun), ("Lisbon.", true));
    assert_eq!(data, Some(json!({"answer": "Lisbon"})));
}

#[test]
fn words_after_the_data_bring_nothing_of_it_into_the_answer() {
    let (text, begun, _) = read(
        "Lisbon.\n```answer_picture\n{\"answer\":\"Lisbon\"}\n```\nIt lies on the Tagus, and its old town has seven hills.\n",
    );
    assert_eq!((text.trim_end(), begun), ("Lisbon.", true));
}

#[test]
fn a_typed_answer_goes_on_after_the_data() {
    let written = "Lisbon.\n```answer_picture\n{\"answer\":\"Lisbon\"}\n```\nIt lies on the Tagus.\n\n- Hills\n";
    let (text, begun, data) = read_as(true, written);
    assert_eq!(text, "Lisbon.\n\nIt lies on the Tagus.\n\n- Hills\n");
    assert_eq!((begun, data), (true, Some(json!({"answer": "Lisbon"}))));

    let mut picture = Picture::new(true);
    picture.push(written);
    assert_eq!(picture.sizes(), (text.len(), written.len()));
}

#[test]
fn a_typed_answer_keeps_its_words_whatever_the_data_is_like() {
    let big = format!("{{\"answer\":\"{}\"}}", "x".repeat(12_001));
    for data in ["{\"answer\":", "[1]", "no data", &big] {
        let written = format!("Lisbon.\n```answer_picture\n{data}\n```\nIt lies on the Tagus.");
        let (text, _, picture) = read_as(true, &written);
        assert_eq!(text, "Lisbon.\n\nIt lies on the Tagus.");
        assert_eq!(picture, None);
    }
    let twice = "A.\n```answer_picture\n{\"a\":1}\n```\nB.\n```answer_picture\n{\"a\":2}\n```\nC.";
    assert_eq!(
        read_as(true, twice),
        ("A.\n\nB.\n\nC.".to_owned(), true, None)
    );
    let broken = read_as(true, "Lisbon.\n```answer_picture\n{\"answer\":\"Lis");
    assert_eq!(broken, ("Lisbon.\n".to_owned(), true, None));
}

#[test]
fn an_unfinished_block_is_dropped() {
    let (text, begun, data) = read("Lisbon.\n```answer_picture\n{\"answer\":\"Lis");
    assert_eq!((text.trim_end(), begun, data), ("Lisbon.", true, None));
}

#[test]
fn other_code_and_plain_answers_stay_whole() {
    for answer in [
        "Lisbon.",
        "Use this:\n```sh\nls\n```\nDone.",
        "It ends with\n```",
    ] {
        for typed in [false, true] {
            assert_eq!(read_as(typed, answer), (answer.to_owned(), false, None));
        }
    }
}

#[test]
fn tags_that_the_model_puts_around_the_block_are_never_read() {
    let data = "{\"template\":\"fact\",\"answer\":\"Lisbon\"}";
    let (text, _, picture) = read_as(
        true,
        &format!(
            "Lisbon.\n\n<<answer_picture>>\n```answer_picture\n{data}\n```\n<</answer_picture>>\nMore."
        ),
    );
    assert_eq!(text, "Lisbon.\n\n\nMore.");
    assert!(picture.is_some());
    let (text, _, picture) = read_as(
        true,
        &format!("Lisbon.\n<answer_picture>\n{data}\n</answer_picture>"),
    );
    assert_eq!((text.as_str(), picture), ("Lisbon.\n", None));
    for answer in ["a < b\n<b>bold</b>\n{\"a\": 1}", "<answer>", "<"] {
        assert_eq!(read_as(true, answer).0, answer);
    }
}

#[test]
fn an_answer_ends_before_a_tag_of_the_models_own_working() {
    for tag in [
        "<reasoning_effort>10</reasoning_effort>",
        "<thinking>",
        "</thinking>",
        "[[suggested_followup_message]]",
        "[[/suggested_followup_message]]",
    ] {
        let (text, _, _) = read_as(
            true,
            &format!("Cats purr.\n\n{tag}\n\nCan you tell me more?"),
        );
        assert_eq!(text, "Cats purr.\n\n");
    }
    for answer in [
        "Use <thinking> here.",
        "```xml\n<thinking>\n```\nDone.",
        "<th>Name</th>\nDone.",
        "<b",
        "[",
        "[Cats](wiki:Cat) purr.",
        "[[1]] A note.",
        "Yes.\n<<suggested_followup_message>>\nWhy?\n</suggested_followup_message>",
        "Yes.\n<<suggested_followup_message>>\nWhy?\n<</suggested_followup_message>>",
    ] {
        assert_eq!(read_as(true, answer).0, answer);
    }
}

#[test]
fn the_person_does_not_pay_for_the_picture() {
    let usage = |input, cache_read| Usage {
        input,
        output: 300,
        cache_read,
        ..Usage::default()
    };
    let paid = usage(9_000, 8_000).without_picture(2_500, (100, 400), true);
    assert_eq!(
        (paid.input, paid.cache_read, paid.output),
        (6_500, 5_500, 75)
    );
    // This provider counts cached text apart from the rest.
    let paid = usage(1_000, 8_000).without_picture(2_500, (400, 400), false);
    assert_eq!(
        (paid.input, paid.cache_read, paid.output),
        (1_000, 5_500, 300)
    );
    let paid = usage(9_000, 0).without_picture(2_500, (400, 400), false);
    assert_eq!((paid.input, paid.cache_read), (6_500, 0));
}
