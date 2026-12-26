//! The suggested reply never reaches the visible text.

use super::Suggestion;

fn read(pieces: &[&str]) -> (String, Option<String>) {
    let mut filter = Suggestion::default();
    let mut text: String = pieces.iter().map(|piece| filter.push(piece)).collect();
    let (rest, suggestion) = filter.finish();
    text += &rest;
    (text, suggestion)
}

#[test]
fn separates_a_marker_that_arrives_in_pieces() {
    let whole = "Yes.\n<<suggested_followup_message>>How often?<</suggested_followup_message>>\n";
    let expected = ("Yes.\n".to_owned(), Some("How often?".to_owned()));
    assert_eq!(read(&[whole]), expected);
    let single: Vec<String> = whole.chars().map(String::from).collect();
    let single: Vec<&str> = single.iter().map(String::as_str).collect();
    assert_eq!(read(&single), expected);
    let xml = "<<suggested_followup_message>>How?</suggested_followup_message>";
    assert_eq!(read(&[xml]), (String::new(), Some("How?".into())));
}

#[test]
fn keeps_lookalikes_and_drops_unfinished_metadata() {
    assert_eq!(read(&["a <b> <<sug"]), ("a <b> <<sug".into(), None));
    assert_eq!(read(&["<<sum>> x"]), ("<<sum>> x".into(), None));
    let fenced = "```\n<<suggested_followup_message>>x\n```";
    assert_eq!(read(&[fenced]), (fenced.into(), None));
    assert_eq!(
        read(&["Ok\n<<suggested_followup_message>>Ho"]),
        ("Ok\n".into(), None)
    );
}

#[test]
fn refuses_long_or_followed_suggestions() {
    let long = format!(
        "<<suggested_followup_message>>{}<</suggested_followup_message>>",
        "a".repeat(97)
    );
    assert_eq!(read(&[&long]), (String::new(), None));
    let followed = "<<suggested_followup_message>>A?<</suggested_followup_message>> more";
    assert_eq!(read(&[followed]), (String::new(), None));
}
