//! Numbers that a text writes as words, as answers in a call do: "sixteenth-century", "one and a half",
//! "neunzehnhundertfünf". English and German; numbers in other languages count only when written in digits.
//!
//! Reads only what the text states, joined as it is spoken: "eighteen seventy-nine" is 1879, not 18 and 79.
//! Words that can mean something else state no number: "several hundred", "a twenty second timer", "halb drei",
//! "the first half", "a quarter of an hour" and "the old quarter".

const SMALL: [&str; 20] = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
];
/// Without "second", which is also a span of time.
const SMALL_ORDINALS: [&str; 20] = [
    "zeroth",
    "first",
    "",
    "third",
    "fourth",
    "fifth",
    "sixth",
    "seventh",
    "eighth",
    "ninth",
    "tenth",
    "eleventh",
    "twelfth",
    "thirteenth",
    "fourteenth",
    "fifteenth",
    "sixteenth",
    "seventeenth",
    "eighteenth",
    "nineteenth",
];
const TENS: [&str; 8] = [
    "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
];
const SCALES: [(&str, u64); 3] = [
    ("billion", 1_000_000_000),
    ("million", 1_000_000),
    ("thousand", 1_000),
];
/// The first half of a year said in two parts, as in "eighteen seventy-nine".
/// Not from 11 on: "eleven twenty" is a time of day.
const CENTURIES: std::ops::RangeInclusive<u64> = 13..=20;
/// After these words a number is only a rough size: "several hundred", "ein paar tausend".
const VAGUE: [&str; 10] = [
    "half", "few", "several", "many", "some", "couple", "mehrere", "einige", "paar", "viele",
];

const GERMAN_SMALL: [&str; 20] = [
    "null",
    "ein",
    "zwei",
    "drei",
    "vier",
    "fünf",
    "sechs",
    "sieben",
    "acht",
    "neun",
    "zehn",
    "elf",
    "zwölf",
    "dreizehn",
    "vierzehn",
    "fünfzehn",
    "sechzehn",
    "siebzehn",
    "achtzehn",
    "neunzehn",
];
const GERMAN_TENS: [&str; 8] = [
    "zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig",
];
/// Endings of "sechzehnten", "zwanzigste" and "sechziger", the longer ones first.
const GERMAN_ENDINGS: [&str; 11] = [
    "sten", "ster", "stes", "stem", "ste", "ten", "ter", "tes", "tem", "te", "er",
];

/// Every number that the text writes as words, in the notation of [`crate::numbers::stated`].
pub(crate) fn stated(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for run in runs(text) {
        let mut at = 0;
        while at < run.len() {
            let before = at.checked_sub(1).map_or("", |before| run[before].as_str());
            // "half a million", "three quarters of a million".
            let vague = VAGUE.contains(&before) || (before == "of" && run[at] == "a");
            let Some((number, used)) = read(&run[at..]) else {
                at += 1;
                continue;
            };
            if !vague {
                found.push(number);
            }
            at += used;
        }
    }
    found
}

/// Words with only spaces or hyphens between them; a comma or a full stop ends a number.
fn runs(text: &str) -> Vec<Vec<String>> {
    let mut runs = vec![Vec::new()];
    let mut word = String::new();
    for letter in text.chars().chain(['.']) {
        if letter.is_alphabetic() {
            word.extend(letter.to_lowercase());
            continue;
        }
        let last = runs.len() - 1;
        if !word.is_empty() {
            runs[last].push(std::mem::take(&mut word));
        }
        if !letter.is_whitespace() && !matches!(letter, '-' | '\u{2010}' | '\u{2011}') {
            runs.push(Vec::new());
        }
    }
    runs
}

/// The number the words begin with, and how many words it takes.
fn read(words: &[String]) -> Option<(String, usize)> {
    if let Some((decimals, used)) = part_alone(words) {
        return Some((format!("0.{decimals}"), used));
    }
    if let Some(whole) = german_half(&words[0]) {
        return Some((format!("{whole}.5"), 1));
    }
    let (whole, used) = english(words).or_else(|| german(&words[0]).map(|whole| (whole, 1)))?;
    let rest = &words[used..];
    let and = |word: &String| word == "and" || word == "und";
    if rest.first().is_some_and(and)
        && let Some((decimals, more)) = part_after_whole(&rest[1..])
    {
        return Some((format!("{whole}.{decimals}"), used + 1 + more));
    }
    if rest
        .first()
        .is_some_and(|word| word == "point" || word == "komma")
    {
        let digits: Vec<String> = rest[1..]
            .iter()
            .map_while(|word| digit(word))
            .map(|digit| digit.to_string())
            .collect();
        let decimals = digits.concat();
        let decimals = decimals.trim_end_matches('0');
        if !decimals.is_empty() {
            return Some((format!("{whole}.{decimals}"), used + 1 + digits.len()));
        }
    }
    Some((whole.to_string(), used))
}

/// A part of one whole that can mean nothing else: "half a cup", "three quarters", "eine halbe Tasse".
fn part_alone(words: &[String]) -> Option<(&'static str, usize)> {
    let word = |at: usize| words.get(at).map_or("", String::as_str);
    match (word(0), word(1)) {
        // "half a million" is another number.
        ("half", "a" | "an") if SCALES.iter().all(|(name, _)| *name != word(2)) => Some(("5", 2)),
        ("one", "half") | ("eine", "halbe") | ("einen", "halben") => Some(("5", 2)),
        ("three", "quarters") | ("drei", "viertel") => Some(("75", 2)),
        ("dreiviertel", _) => Some(("75", 1)),
        _ => None,
    }
}

/// What stands after "one and": its decimals and how many words it takes.
fn part_after_whole(words: &[String]) -> Option<(&'static str, usize)> {
    let word = |at: usize| words.get(at).map_or("", String::as_str);
    match (word(0), word(1)) {
        ("a" | "one", "half") | ("eine", "halbe") => Some(("5", 2)),
        ("a" | "one", "quarter") => Some(("25", 2)),
        ("three", "quarters") => Some(("75", 2)),
        _ => None,
    }
}

fn digit(word: &str) -> Option<u64> {
    if word == "eins" {
        return Some(1);
    }
    place(&SMALL, word)
        .or_else(|| place(&GERMAN_SMALL, word))
        .filter(|value| *value < 10)
}

fn place(list: &[&str], word: &str) -> Option<u64> {
    let at = list.iter().position(|known| *known == word)?;
    u64::try_from(at).ok()
}

/// A number of English words, the largest one that is spoken without a break.
fn english(words: &[String]) -> Option<(u64, usize)> {
    let mut total = 0;
    let mut current: Option<u64> = None;
    let mut scale_before = u64::MAX;
    let mut used = 0;
    // "a hundred"; without a word before it, "hundred" is no exact amount.
    let is_scale =
        |word: &String| word == "hundred" || SCALES.iter().any(|(name, _)| *name == word.as_str());
    if words.first().is_some_and(|word| word == "a") && words.get(1).is_some_and(is_scale) {
        current = Some(1);
        used = 1;
    }
    while let Some(word) = words.get(used) {
        let joined = word == "and" && used > 0 && current.is_none_or(|value| value % 100 == 0);
        let at = used + usize::from(joined);
        if words.get(at..).is_some_and(may_be_a_time) {
            return None;
        }
        if let Some((small, more, last)) = words.get(at..).and_then(below_hundred) {
            current = Some(match current {
                None => small,
                Some(value) if value >= 100 && value % 100 == 0 => value + small,
                Some(value) if total == 0 && CENTURIES.contains(&value) && small >= 10 => {
                    value * 100 + small
                }
                Some(_) => break,
            });
            used = at + more;
            if last {
                break;
            }
            continue;
        }
        if joined {
            break;
        }
        let (word, last) = word
            .strip_suffix("th")
            .map_or((word.as_str(), false), |word| (word, true));
        let Some(value) = current else {
            break;
        };
        if word == "hundred" && value < 100 {
            current = Some(value * 100);
        } else if let Some((_, scale)) = SCALES
            .iter()
            .find(|(name, scale)| *name == word && *scale < scale_before)
        {
            total += value * scale;
            current = None;
            scale_before = *scale;
        } else {
            break;
        }
        used += 1;
        if last {
            break;
        }
    }
    (used > 0).then(|| (total + current.unwrap_or(0), used))
}

/// "twenty second" is a rank or a span of time.
fn may_be_a_time(words: &[String]) -> bool {
    matches!(words, [tens, second, ..] if second == "second" && TENS.contains(&tens.as_str()))
}

/// A number below a hundred, how many words it takes, and whether it ends there, as "sixteenth" does.
fn below_hundred(words: &[String]) -> Option<(u64, usize, bool)> {
    let unit = |word: &str| {
        place(&SMALL, word)
            .map(|value| (value, false))
            .or_else(|| place(&SMALL_ORDINALS, word).map(|value| (value, true)))
    };
    let first = words.first()?;
    if let Some((value, last)) = unit(first) {
        return Some((value, 1, last));
    }
    if let Some(tens) = place(&TENS, first) {
        let tens = (tens + 2) * 10;
        return Some(match words.get(1).and_then(|word| unit(word)) {
            Some((value, last)) if (1..10).contains(&value) => (tens + value, 2, last),
            _ => (tens, 1, false),
        });
    }
    // "twentieth" and "the sixties".
    let stem = first
        .strip_suffix("ieth")
        .or_else(|| first.strip_suffix("ies"))?;
    let tens = place(&TENS, &format!("{stem}y"))?;
    Some(((tens + 2) * 10, 1, true))
}

/// One German word: "achtundzwanzig", "sechzehnten", "neunzehnhundertfünf". An article is no number.
fn german(word: &str) -> Option<u64> {
    let word = word.replace("dreissig", "dreißig");
    let whole = german_whole(&word).or_else(|| {
        GERMAN_ENDINGS
            .iter()
            .find_map(|ending| german_whole(word.strip_suffix(ending)?))
    })?;
    (whole != 1 || word == "eins").then_some(whole)
}

/// "anderthalb" and "zweieinhalb": the whole number before the half.
fn german_half(word: &str) -> Option<u64> {
    if word == "anderthalb" {
        return Some(1);
    }
    german_whole(word.strip_suffix("einhalb")?)
}

fn german_whole(word: &str) -> Option<u64> {
    for (name, scale, most) in [("tausend", 1000, 999), ("hundert", 100, 19)] {
        if let Some((before, after)) = word.split_once(name) {
            let many = if before.is_empty() {
                1
            } else {
                german_whole(before)?
            };
            let after = after.strip_prefix("und").unwrap_or(after);
            let rest = if after.is_empty() {
                0
            } else {
                german_whole(after)?
            };
            return (many <= most && rest < scale).then_some(many * scale + rest);
        }
    }
    if let Some(value) = place(&GERMAN_SMALL, word) {
        return Some(value);
    }
    if word == "eins" {
        return Some(1);
    }
    let (unit, tens) = word
        .split_once("und")
        .map_or((None, word), |(unit, tens)| (Some(unit), tens));
    let tens = (place(&GERMAN_TENS, tens)? + 2) * 10;
    match unit {
        None => Some(tens),
        Some(unit) => place(&GERMAN_SMALL, unit)
            .filter(|unit| (1..10).contains(unit))
            .map(|unit| tens + unit),
    }
}
