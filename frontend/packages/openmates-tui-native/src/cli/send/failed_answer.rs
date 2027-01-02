//! Plain words for an answer the server could not produce.
//!
//! CLI adapter: the backend sends a translation key instead of an answer when the
//! AI step failed (`websockets.py`). The web app translates it, a terminal would
//! show the bare key. JSON output keeps the key for scripts.

const FAILED_KEY: &str = "chat.an_error_occured";
const FAILED: &str = "Sorry, something went wrong and there is no answer. If this is your own server, check that it has an AI provider (openmates server ai key openrouter) and look at: openmates server logs";

/// `content`, or a readable explanation when it is the failure key.
pub(super) fn readable(content: &str) -> &str {
    if content.trim() == FAILED_KEY {
        FAILED
    } else {
        content
    }
}

#[cfg(test)]
mod tests {
    //! The failure key never reaches the terminal; real answers are unchanged.
    use super::*;

    #[test]
    fn explains_the_failure_key_and_keeps_answers() {
        assert_eq!(readable(" chat.an_error_occured\n"), FAILED);
        assert_eq!(readable("The answer is 391."), "The answer is 391.");
    }
}
