//! The picture's data never reaches the shown text, however it is cut into pieces.

use super::*;

const ANSWER: &str = "It is Canberra.\n\n```answer_picture\n{\"template\":\"fact\"}\n```\n";

fn text(events: impl IntoIterator<Item = AgentEvent>) -> String {
    events
        .into_iter()
        .map(|event| match event {
            AgentEvent::Text { text, .. } => text,
            other => panic!("unexpected {other:?}"),
        })
        .collect()
}

#[test]
fn takes_the_data_out_at_every_piece_size() {
    for size in 1..ANSWER.len() {
        let mut answer = AnswerText::default();
        let mut shown = String::new();
        for piece in ANSWER.as_bytes().chunks(size) {
            let piece = std::str::from_utf8(piece).expect("plain text");
            shown += &text(answer.push("a".into(), piece));
        }
        let (rest, picture) = answer.finish();
        shown += &text(rest);
        assert_eq!(shown.trim_end(), "It is Canberra.", "pieces of {size}");
        assert_eq!(picture.expect("data")["template"], "fact");
    }
}

#[test]
fn text_after_the_data_goes_on_being_shown() {
    let mut answer = AnswerText::default();
    let mut shown = String::new();
    for piece in format!("{ANSWER}\nIt was chosen in 1908.").split_inclusive(' ') {
        shown += &text(answer.push("a".into(), piece));
    }
    let (rest, picture) = answer.finish();
    shown += &text(rest);
    assert_eq!(shown, "It is Canberra.\n\nIt was chosen in 1908.");
    assert!(picture.is_some());
}

#[test]
fn keeps_other_code_blocks_and_hands_out_a_held_back_end() {
    let mut answer = AnswerText::default();
    let shown = text(answer.push("a".into(), "Run:\n```sh\nls\n```\n``"));
    assert_eq!(shown, "Run:\n```sh\nls\n```\n");
    // The next block of text ends the first one.
    assert_eq!(text(answer.push("b".into(), "Done.")), "``Done.");
    assert_eq!(answer.finish(), (None, None));
}
