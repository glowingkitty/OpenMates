//! The picture's data within an answer: taken out, held back while writing, never trusted.

use openmates_answer_picture::{
    instruction_after_answer, instruction_in_answer, picture, shown_when_finished,
    shown_while_writing, split_answer,
};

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
    assert!(picture(&data, "en", &written.text).is_ok());
}

#[test]
fn never_shows_a_part_of_the_block_while_the_answer_is_written() {
    let answer = answer();
    for (end, _) in answer.char_indices() {
        let shown = shown_while_writing(&answer[..end]);
        assert!("It is Canberra.\n\n".starts_with(&shown), "{shown:?}");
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
        format!("{DATA}\n```\n```answer_picture\n{DATA}\n```"),
        format!("{{\"a\":\"{}\"}}\n```", "x".repeat(12_000)),
    ] {
        let answer = format!("Done.\n```answer_picture\n{block}");
        let written = split_answer(&answer);
        assert_eq!((written.text.as_str(), written.picture), ("Done.", None));
        assert_eq!(written.details, "");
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

#[test]
fn details_after_the_data_are_shown_and_kept_apart_from_the_short_answer() {
    let answer = format!(
        "{}\nIt was chosen in 1908.\n\n- `a`\n```sh\nls\n```\n",
        answer()
    );
    let written = split_answer(&answer);
    assert_eq!(written.text, "It is Canberra.");
    assert_eq!(
        written.details,
        "It was chosen in 1908.\n\n- `a`\n```sh\nls\n```"
    );
    assert_eq!(written.picture.expect("data")["answer"], "Canberra");

    let whole = "It is Canberra.\n\nIt was chosen in 1908.\n\n- `a`\n```sh\nls\n```\n";
    assert_eq!(shown_when_finished(&answer), whole);
    let mut before = String::new();
    for end in (0..=answer.len()).filter(|end| answer.is_char_boundary(*end)) {
        let shown = shown_while_writing(&answer[..end]);
        assert!(
            shown.starts_with(&before) && whole.starts_with(&shown),
            "{shown:?}"
        );
        before = shown;
    }
}

#[test]
fn a_spoken_answer_ends_with_the_data_and_has_no_details_behind_it() {
    let (within, after) = (instruction_in_answer(), instruction_after_answer());
    assert!(after.contains("very last thing you write") && !after.contains("longer details"));
    let rules = |text: &str| {
        text.split_once(": one block")
            .map(|(_, rules)| rules.to_owned())
    };
    assert_eq!(
        rules(&after).expect("the rules"),
        rules(&within).expect("the rules")
    );
}

#[test]
fn a_second_block_gives_no_picture_and_loses_no_text() {
    let block = format!("```answer_picture\n{DATA}\n```\n");
    let written = split_answer(&format!("One.\n{block}Two.\n{block}Three."));
    assert_eq!(written.text, "One.");
    assert_eq!(written.details, "Two.\n\nThree.");
    assert_eq!(written.picture, None);
}
