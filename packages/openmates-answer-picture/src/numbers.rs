//! Compares the numbers a picture shows with those its text states, however they are written.
//!
//! 7.20 and 7.2 are one number, and so are 1,260 and 1260. Only the notation is levelled, never the value:
//! 1,200 is not 12. Digits of other scripts count as the same digits.

/// A clock face, a step or a small count may show these without the text stating them.
const SMALL: u32 = 12;

/// Every number of a text in one common notation.
pub(crate) fn stated(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for run in runs(text) {
        found.extend(levelled(&run));
    }
    found
}

/// Whether each number of `text` is known or small.
pub(crate) fn all_known(text: &str, known: &[String]) -> bool {
    stated(text).iter().all(|number| is_known(number, known))
}

/// Like [`all_known`] for a number that is data: its point is always a decimal point.
pub(crate) fn plain_known(number: &str, known: &[String]) -> bool {
    is_known(number.trim_start_matches('-'), known)
}

fn is_known(number: &str, known: &[String]) -> bool {
    number.parse::<u32>().is_ok_and(|value| value <= SMALL)
        || known.iter().any(|other| other == number)
}

/// Digits with the marks between them: `1.234,50`, `24.12.2026`, `10 000` with a narrow space.
fn runs(text: &str) -> Vec<String> {
    let mut runs = vec![String::new()];
    for letter in text.chars() {
        let letter = digit(letter).unwrap_or(letter);
        let last = runs.len() - 1;
        if letter.is_ascii_digit() || (is_mark(letter) && !runs[last].is_empty()) {
            runs[last].push(letter);
        } else if !runs[last].is_empty() {
            runs.push(String::new());
        }
    }
    runs.iter()
        .map(|run| run.trim_end_matches(is_mark).to_owned())
        .filter(|run| !run.is_empty())
        .collect()
}

fn is_mark(letter: char) -> bool {
    matches!(letter, '.' | ',' | '\'' | '’' | '\u{a0}' | '\u{202f}')
}

fn digit(letter: char) -> Option<char> {
    // The zeros of Arabic, Persian, Devanagari, Bengali, Thai and full-width digits.
    [0x660, 0x6f0, 0x966, 0x9e6, 0xe50, 0xff10]
        .into_iter()
        .find_map(|zero| {
            char::from_digit(
                u32::from(letter)
                    .checked_sub(zero)
                    .filter(|value| *value < 10)?,
                10,
            )
        })
}

fn levelled(run: &str) -> Vec<String> {
    let groups: Vec<&str> = run.split(is_mark).collect();
    let marks: Vec<char> = run.chars().filter(|letter| is_mark(*letter)).collect();
    let Some((last, before)) = groups.split_last() else {
        return Vec::new();
    };
    let thousands = |groups: &[&str]| {
        groups
            .first()
            .is_some_and(|first| (1..=3).contains(&first.len()) && !first.starts_with('0'))
            && groups.iter().skip(1).all(|group| group.len() == 3)
    };
    if before.is_empty() || thousands(&groups) {
        return vec![whole(&groups.concat())];
    }
    let one_mark_before = marks[..marks.len() - 1]
        .iter()
        .all(|mark| *mark != marks[marks.len() - 1]);
    if one_mark_before && (before.len() == 1 || thousands(before)) {
        let part = last.trim_end_matches('0');
        let whole = whole(&before.concat());
        return vec![if part.is_empty() {
            whole
        } else {
            format!("{whole}.{part}")
        }];
    }
    // A date or a list written without spaces.
    groups
        .iter()
        .filter(|group| !group.is_empty())
        .map(|group| whole(group))
        .collect()
}

fn whole(digits: &str) -> String {
    let bare = digits.trim_start_matches('0');
    if bare.is_empty() {
        "0".into()
    } else {
        bare.into()
    }
}
