//! Compares the numbers a picture shows with those its text states, however they are written.
//!
//! 7.20 and 7.2 are one number, and so are 1,260 and 1260. Only the notation is levelled, never the value:
//! 1,200 is not 12. Digits of other scripts count as the same digits, and 1½, 1 1/2 and 1.5 are one number.

/// A clock face, a step or a small count may show these without the text stating them.
const SMALL: u32 = 12;

/// Fractions people write in one sign or with a slash, and their decimals.
const FRACTIONS: [(char, &str, &str); 5] = [
    ('½', "1/2", "5"),
    ('¼', "1/4", "25"),
    ('¾', "3/4", "75"),
    ('⅓', "1/3", "33"),
    ('⅔', "2/3", "67"),
];
/// A whole number before a fraction has at most this many digits when a space stands between them.
const WHOLE_BEFORE_SPACE: usize = 2;

/// Every number of a text in one common notation.
pub(crate) fn stated(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for run in runs(&without_fractions(text)) {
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

/// Whether a bar is as long as the number written on it, and the text states every number it shows. Unlike
/// elsewhere, small numbers count too: a bar is a claim about an amount.
pub(crate) fn bar_known(label: &str, length: &str, known: &[String]) -> bool {
    let shown = stated(label);
    shown.iter().any(|number| number == length) && shown.iter().all(|number| known.contains(number))
}

fn is_known(number: &str, known: &[String]) -> bool {
    number.parse::<u32>().is_ok_and(|value| value <= SMALL)
        || known.iter().any(|other| other == number)
}

/// The text with every fraction as a decimal: `1½` and `1 1/2` become `1.5`, `¼` becomes `0.25`.
fn without_fractions(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(letter) = rest.chars().next() {
        let after_number = out.ends_with(|last: char| last.is_ascii_digit() || last == '/');
        let found = FRACTIONS.iter().find_map(|(sign, slashed, decimals)| {
            if let Some(left) = rest.strip_prefix(*sign) {
                return Some((left, *decimals));
            }
            let left = rest.strip_prefix(slashed).filter(|_| !after_number)?;
            (!left.starts_with(|next: char| next.is_ascii_digit() || next == '/'))
                .then_some((left, *decimals))
        });
        let Some((left, decimals)) = found else {
            out.push(letter);
            rest = &rest[letter.len_utf8()..];
            continue;
        };
        let bare = out.trim_end_matches([' ', '\u{a0}', '\u{202f}']).len();
        let before = &out[..bare];
        let digits = before.len()
            - before
                .trim_end_matches(|last: char| last.is_ascii_digit())
                .len();
        if digits > 0 && (bare == out.len() || digits <= WHOLE_BEFORE_SPACE) {
            out.truncate(bare);
        } else {
            out.push('0');
        }
        out.push('.');
        out.push_str(decimals);
        rest = left;
    }
    out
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
