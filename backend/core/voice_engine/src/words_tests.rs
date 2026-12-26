//! Which transcript changes keep an early answer and which discard it.

use super::same_words;

#[test]
fn keeps_an_answer_when_only_writing_changes() {
    assert!(same_words(
        "what is the capital of france",
        "What is the capital of France."
    ));
    assert!(same_words("Hello,  there", "hello there!"));
}

#[test]
fn discards_an_answer_when_words_meaning_or_numbers_change() {
    assert!(!same_words(
        "what is the capital of",
        "what is the capital of France"
    ));
    assert!(!same_words("You like it.", "You like it?"));
    assert!(!same_words("what is 3.5 times 2", "what is 35 times 2"));
    assert!(!same_words("add -5", "add 5"));
    assert!(!same_words("", ""));
}
