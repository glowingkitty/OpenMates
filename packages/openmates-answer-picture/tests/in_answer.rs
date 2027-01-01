//! The picture's data at the end of an answer: taken out, held back while writing, never trusted.

use openmates_answer_picture::{instruction_in_answer, picture, shown_while_writing, split_answer};

const DATA: &str = r#"{"template":"fact","answer":"Canberra","emoji":"🦘"}"#;

fn answer() -> String {
    format!("It is Canberra.\n\n```answer_picture\n{DATA}\n```\n")
}

#[test]
fn takes_the_data_out_of_the_answer_and_the_same_check_accepts_it() {
    let answer = answer();
    let written = split_answer(&answer);
    assert_eq!(written.text, "It is Canberra.");
    let data = written.picture.expect("data");
    assert!(picture(&data, "en", written.text).is_ok());
}

#[test]
fn never_shows_a_part_of_the_block_while_the_answer_is_written() {
    let answer = answer();
    for (end, _) in answer.char_indices() {
        let shown = shown_while_writing(&answer[..end]);
        assert!("It is Canberra.\n\n".starts_with(shown), "{shown:?}");
    }
}

#[test]
fn leaves_an_answer_without_data_as_it_is() {
    for text in [
        "Plain.",
        "",
        "```sh\nls\n```",
        "Say ```answer_picture``` once",
        "```answer_pictures\n{}\n```",
    ] {
        assert_eq!(split_answer(text).text, text);
        assert_eq!(split_answer(text).picture, None);
    }
}

#[test]
fn broken_or_misplaced_data_counts_as_missing_and_stays_hidden() {
    for block in [
        "{\"template\":".to_owned(),
        "[1]\n```".to_owned(),
        format!("{DATA}\n```\nAnd more."),
        format!("{DATA}\n```\n```answer_picture\n{DATA}\n```"),
        format!("{{\"a\":\"{}\"}}\n```", "x".repeat(12_000)),
    ] {
        let answer = format!("Done.\n```answer_picture\n{block}");
        let written = split_answer(&answer);
        assert_eq!((written.text, written.picture), ("Done.", None));
    }
}

#[test]
fn the_instruction_names_every_form_and_keeps_the_shared_rules() {
    let text = instruction_in_answer();
    for word in [
        "\"fact\"",
        "\"number\"",
        "\"yesno\"",
        "\"steps\"",
        "\"explanation\"",
        "First rule:",
        "answer* (text 28)",
    ] {
        assert!(text.contains(word), "{word}");
    }
    assert!(!text.contains("`picture`") && !text.contains("Title: what"));
}
