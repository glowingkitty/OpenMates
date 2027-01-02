//! Finds where growing answer text can be cut for speech, and words that must
//! not leave the call early.
//!
//! The cuts follow `voice_speech_source_boundaries` of the API, which names the
//! spoken segments. A cut found here too late only delays a clause.

/// Shortest clause that may end at a comma, colon or semicolon.
const SOFT_CLAUSE: usize = 80;
/// Longest clause before any space may end it.
const LONG_CLAUSE: usize = 240;

/// End of the last clause that is certainly complete after `from`.
///
/// The returned text includes the white space that proves the end. Code,
/// links and structured blocks never contain a cut.
pub(crate) fn last_cut(text: &str, from: usize) -> Option<usize> {
    cuts(text, from).last()
}

/// End of the first clause after `from` that contains something to say.
pub(crate) fn first_cut(text: &str) -> Option<usize> {
    cuts(text, 0).find(|end| speakable(&text[..*end]))
}

/// True when prose is left besides code and markup.
pub(crate) fn speakable(text: &str) -> bool {
    let mut state = Masking::default();
    let mut lines = text.split_inclusive('\n');
    lines.any(|line| {
        let fence = state.line(line);
        !fence
            && line
                .chars()
                .any(|sign| state.sign(sign) && sign.is_alphanumeric())
    })
}

/// Tracks code, links and structured blocks while walking over the text.
#[derive(Default)]
struct Masking {
    fenced: bool,
    code: bool,
    depth: usize,
}

impl Masking {
    /// Start a line; true when it belongs to a fenced block.
    fn line(&mut self, line: &str) -> bool {
        let marker = line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~");
        if marker {
            self.fenced = !self.fenced;
        }
        self.fenced || marker
    }

    /// Take one sign; true when it is ordinary prose.
    fn sign(&mut self, sign: char) -> bool {
        match sign {
            '`' => {
                self.code = !self.code;
                return false;
            }
            '[' | '{' if !self.code => self.depth += 1,
            ']' | '}' if !self.code => {
                self.depth = self.depth.saturating_sub(1);
                return false;
            }
            _ => {}
        }
        !self.code && self.depth == 0
    }
}

fn cuts(text: &str, from: usize) -> impl Iterator<Item = usize> {
    let mut found = Vec::new();
    let mut masking = Masking::default();
    let (mut offset, mut start) = (0, 0);
    for line in text.split_inclusive('\n') {
        if masking.line(line) {
            offset += line.len();
            continue;
        }
        // Punctuation that ends a clause when white space follows.
        let mut ending: Option<char> = None;
        for (index, sign) in line.char_indices() {
            let prose = masking.sign(sign);
            let end = offset + index + sign.len_utf8();
            let length = text[start..end].chars().count();
            let cut = prose
                && match sign {
                    '。' | '！' | '？' | '\n' => true,
                    _ if sign.is_whitespace() => match ending {
                        Some('.' | '!' | '?') => true,
                        Some(_) => length > SOFT_CLAUSE,
                        None => length >= LONG_CLAUSE,
                    },
                    _ => false,
                };
            if cut {
                start = end;
                ending = None;
                if end > from {
                    found.push(end);
                }
                continue;
            }
            ending = match sign {
                '.' | '!' | '?' | ';' | ',' | ':' if prose => Some(sign),
                '"' | '\'' | '”' | '’' | ')' | '*' | '_' | '~' | ']'
                    if matches!(ending, Some('.' | '!' | '?')) =>
                {
                    ending
                }
                _ => None,
            };
        }
        offset += line.len();
    }
    found.into_iter()
}

/// True for words that may hold an address or a longer number.
///
/// The device replaces private details before it sends a turn. These words
/// arrive earlier, so they wait for the ordinary, filtered path.
pub(crate) fn private_shape(text: &str) -> bool {
    if text.contains('@') {
        return true;
    }
    let mut digits = 0;
    for sign in text.chars() {
        if sign.is_ascii_digit() || sign.is_numeric() {
            digits += 1;
            if digits >= 5 {
                return true;
            }
        } else if !(sign.is_whitespace() || "./()+-".contains(sign)) {
            digits = 0;
        }
    }
    let words: Vec<String> = text.split_whitespace().map(str::to_lowercase).collect();
    words.windows(4).any(|part| {
        matches!(part[0].as_str(), "at" | "ät") && matches!(part[2].as_str(), "dot" | "punkt")
    })
}

#[cfg(test)]
#[path = "clauses_tests.rs"]
mod tests;
