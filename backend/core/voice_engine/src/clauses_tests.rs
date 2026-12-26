//! Cuts for speech and the words that wait for the filtered path.

use super::{first_cut, last_cut, private_shape, speakable};

#[test]
fn cuts_only_after_a_proven_sentence_end() {
    assert_eq!(first_cut("Water it daily."), None);
    assert_eq!(first_cut("Water it daily. The"), Some(16));
    assert_eq!(first_cut("Use 2.5 litres"), None);
    assert_eq!(first_cut("Er sagte \"ja.\" Dann"), Some(15));
    assert_eq!(first_cut("水をやる。"), Some("水をやる。".len()));
}

#[test]
fn short_comma_clauses_stay_together() {
    assert_eq!(first_cut("Yes, water it"), None);
    let long = format!("{}, and more", "word ".repeat(18).trim_end());
    assert_eq!(first_cut(&long), long.find(" and").map(|end| end + 1));
}

#[test]
fn never_cuts_inside_code_or_links() {
    assert_eq!(first_cut("```\nlet a = 1. \n```\n"), None);
    assert_eq!(first_cut("See [the. page](x) now"), None);
    assert_eq!(first_cut("`a. b` is fine. Next"), Some(16));
}

#[test]
fn later_cuts_start_after_the_spoken_part() {
    let text = "One. Two. Thr";
    assert_eq!(last_cut(text, 0), Some(10));
    assert_eq!(last_cut(text, 10), None);
}

#[test]
fn markup_alone_is_not_speakable() {
    assert!(!speakable("```\ncode\n```"));
    assert!(!speakable("**--**"));
    assert!(speakable("**Yes**"));
}

#[test]
fn private_looking_words_wait() {
    for text in [
        "mail a@b",
        "call 0170 12",
        "anna at example dot org",
        "12-34.5",
    ] {
        assert!(private_shape(text), "{text}");
    }
    for text in [
        "in 1989 there were 3 dots",
        "look at the dot",
        "at 10 o'clock",
    ] {
        assert!(!private_shape(text), "{text}");
    }
}
