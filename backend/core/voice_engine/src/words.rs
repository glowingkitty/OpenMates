//! Decides whether two transcripts say the same words.
//!
//! An answer started early may only be kept when nothing but capital letters,
//! spacing or closing punctuation changed. A question mark, a sign before a
//! number or a changed word always counts as a difference.

/// Punctuation speech recognition adds or drops without changing the words.
const SOFT: [char; 8] = [',', '.', '!', ';', ':', '"', '…', '¿'];

/// Reduce a transcript to its comparable words.
pub(crate) fn spoken_words(text: &str) -> Vec<String> {
    text.split_whitespace()
        .map(|word| word.trim_matches(SOFT).to_lowercase())
        .filter(|word| !word.is_empty())
        .collect()
}

/// True when both transcripts hold the same, non-empty words.
pub(crate) fn same_words(left: &str, right: &str) -> bool {
    let words = spoken_words(left);
    !words.is_empty() && words == spoken_words(right)
}

#[cfg(test)]
#[path = "words_tests.rs"]
mod tests;
