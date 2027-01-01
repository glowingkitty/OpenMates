//! The hand-over marker is recognised across chunks and never released.

use super::{Screen, Screened};

#[test]
fn recognises_a_marker_split_over_chunks() {
    let mut screen = Screen::default();
    assert_eq!(screen.push("[[HAN"), Screened::Hold);
    assert_eq!(screen.push("DOFF]]"), Screened::Handoff(String::new()));
    assert_eq!(
        screen.push(" I look."),
        Screened::Release(" I look.".into())
    );
}

#[test]
fn keeps_the_sentence_around_the_marker_without_the_marker() {
    let mut screen = Screen::default();
    assert_eq!(
        screen.push("One moment.[[HANDOFF]] I look"),
        Screened::Handoff("One moment. I look".into())
    );
}

#[test]
fn releases_ordinary_text_and_a_bracket_that_led_nowhere() {
    let mut screen = Screen::default();
    assert_eq!(screen.push("Paris ["), Screened::Release("Paris ".into()));
    assert_eq!(
        screen.push("France]."),
        Screened::Release("[France].".into())
    );
    assert_eq!(screen.push("Größe ["), Screened::Release("Größe ".into()));
    assert_eq!(screen.finish(), "[");
}
