use super::*;
use crate::protocol::Usage;
use serde_json::json;

/// Every letter arrives alone, which is the hardest case for a held-back line.
fn read(answer: &str) -> (String, bool, Option<Value>) {
    let mut picture = Picture::default();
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
        assert_eq!(read(answer), (answer.to_owned(), false, None));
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
