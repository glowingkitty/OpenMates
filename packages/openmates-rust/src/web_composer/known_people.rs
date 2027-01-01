//! Well-known people are not private: which name findings of the local model may
//! stay readable in "When was Albert Einstein born?".
//! A step after the model, inside the span merge (`web_pii.rs`), asked for by the
//! caller with the option `knownPeopleStayVisible`; without it nothing changes.
//! The names come from `known_people.txt` (origin and licence: `known_people.md`)
//! and are looked up on the device. Only names are affected, and every doubt keeps
//! the name marked. Twin of `knownPeople.ts`; both read the same list file.
//! spec: specifications/features/pii-protection#pii.composer.known-people-not-private
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

/// Longest listed name in words; longer lines of the list would never be found.
pub(crate) const MAX_WORDS: usize = 6;

/// "my", "our", "your" in English and German. "His" and "her" are left out: they
/// belong to questions about the famous person ("Einstein and his wife").
const OWN_WORDS: &[&str] = &[
    "my", "our", "your", "mein", "meine", "meinem", "meinen", "meiner", "meines", "unser",
    "unsere", "unserem", "unseren", "unserer", "unseres", "dein", "deine", "deinem", "deinen",
    "deiner", "deines", "euer", "eure", "eurem", "euren", "eurer", "eures",
];

/// Relations found anywhere in a word, so that "girlfriend", "Zahnarzt" and "Kollegin" count.
const RELATION_PARTS: &[&str] = &[
    "friend",
    "neighbor",
    "neighbour",
    "doctor",
    "dentist",
    "landlord",
    "landlady",
    "tenant",
    "manager",
    "teacher",
    "coach",
    "colleague",
    "coworker",
    "co-worker",
    "partner",
    "husband",
    "wife",
    "brother",
    "sister",
    "mother",
    "father",
    "daughter",
    "uncle",
    "cousin",
    "nephew",
    "niece",
    "grandpa",
    "grandma",
    "lawyer",
    "attorney",
    "accountant",
    "therapist",
    "client",
    "customer",
    "patient",
    "student",
    "roommate",
    "flatmate",
    "classmate",
    "nanny",
    "sitter",
    "contractor",
    "plumber",
    "employee",
    "employer",
    "supervisor",
    "professor",
    "tutor",
    "trainer",
    "family",
    "contact",
    "freund",
    "nachbar",
    "arzt",
    "ärzt",
    "vermieter",
    "mieter",
    "chef",
    "lehrer",
    "anwalt",
    "anwält",
    "kolleg",
    "vater",
    "mutter",
    "bruder",
    "brüder",
    "schwester",
    "onkel",
    "tante",
    "tochter",
    "töchter",
    "kund",
    "klient",
    "therapeut",
    "schüler",
    "doktor",
    "berater",
    "hausmeister",
    "handwerker",
    "familie",
    "neffe",
    "nichte",
    "schwager",
    "schwägerin",
    "betreuer",
    "mitarbeiter",
    "verlobte",
];

/// Short relations that must be the whole word ("son" is also in "reason").
const RELATION_WORDS: &[&str] = &[
    "boss", "bosses", "son", "sons", "mom", "mum", "dad", "aunt", "aunts", "ex", "mate", "mates",
    "buddy", "gp", "vet", "name", "namen", "mann", "frau", "sohn", "söhne", "opa", "oma", "mama",
    "papa", "kind", "kinder", "child", "children", "kid", "kids",
];

/// A greeting or a signature right before the name addresses or names a private person.
const GREETINGS: &[&str] = &[
    "dear",
    "hi",
    "hello",
    "hey",
    "hallo",
    "liebe",
    "lieber",
    "regards",
    "sincerely",
    "cheers",
    "gruß",
    "grüße",
    "grüßen",
    "gruss",
    "grüsse",
    "grüssen",
];

/// The writer says who somebody is: "I am …", "hier ist …".
const INTRODUCTIONS: &[(&str, &str)] = &[
    ("i", "am"),
    ("this", "is"),
    ("ich", "bin"),
    ("ich", "heiße"),
    ("ich", "heisse"),
    ("hier", "ist"),
    ("hier", "spricht"),
];

/// A form of address makes any name a private person's ("Frau Mozart", "Mr. Isaac Newton").
const FORMS_OF_ADDRESS: &[&str] = &["mr", "mrs", "ms", "miss", "mister", "herr", "herrn", "frau"];

/// Before a single name these words speak of somebody else with that surname ("Dr. Mozart").
const TITLES: &[&str] = &[
    "dr",
    "prof",
    "doctor",
    "professor",
    "doktor",
    "familie",
    "family",
];

/// Words between "my" and the relation: "my new family doctor".
const RELATION_REACH: usize = 3;

struct Word {
    /// Lowercase, with a straight apostrophe.
    key: String,
    capital: bool,
    /// UTF-16 offsets.
    start: usize,
    end: usize,
    /// What stands between the previous word and this one.
    gap: String,
}

fn list() -> &'static HashSet<&'static str> {
    static LIST: OnceLock<HashSet<&'static str>> = OnceLock::new();
    LIST.get_or_init(|| {
        include_str!("known_people.txt")
            .lines()
            .filter(|l| !l.is_empty())
            .collect()
    })
}

fn is_word_char(c: char) -> bool {
    c.is_alphabetic() || c.is_ascii_digit()
}

fn is_joiner(c: char) -> bool {
    matches!(c, '\'' | '’' | '-')
}

/// Words of `text`; an apostrophe or hyphen between two word characters belongs to the word.
fn words(text: &str) -> Vec<Word> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let (mut i, mut at, mut gap) = (0, 0, String::new());
    while i < chars.len() {
        if !is_word_char(chars[i]) {
            gap.push(chars[i]);
            at += chars[i].len_utf16();
            i += 1;
            continue;
        }
        let (first, start, mut raw) = (chars[i], at, String::new());
        while i < chars.len()
            && (is_word_char(chars[i])
                || is_joiner(chars[i]) && chars.get(i + 1).is_some_and(|&c| is_word_char(c)))
        {
            raw.push(if chars[i] == '’' { '\'' } else { chars[i] });
            at += chars[i].len_utf16();
            i += 1;
        }
        out.push(Word {
            key: raw.to_lowercase(),
            capital: first.is_uppercase(),
            start,
            end: at,
            gap: std::mem::take(&mut gap),
        });
    }
    out
}

/// The text with the underscores of article references ("@wikipedia:en:Ada_Lovelace") as blanks,
/// so that the name in them is compared like any other. Every offset stays the same.
fn with_article_names(text: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)@wikipedia:[a-z]{2,10}:\S+").expect("fixed pattern compiles")
    })
    .replace_all(text, |found: &regex::Captures<'_>| {
        found[0].replace('_', " ")
    })
    .into_owned()
}

/// Between two words of one name: a blank, with or without the point of an initial.
fn joins(gap: &str) -> bool {
    matches!(gap, " " | "\u{a0}" | "." | ". " | ".\u{a0}")
}

/// The listed name that starts at `words[from]`, as its number of words; the longest one wins.
/// A genitive ("Einstein's", "Einsteins") counts as the name.
fn listed_at(words: &[Word], from: usize) -> Option<usize> {
    let mut reach = 1;
    while reach < MAX_WORDS && from + reach < words.len() && joins(&words[from + reach].gap) {
        reach += 1;
    }
    (1..=reach).rev().find(|&n| {
        let key = words[from..from + n]
            .iter()
            .map(|w| w.key.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        list().contains(key.as_str())
            || ["'s", "s"]
                .iter()
                .any(|end| key.strip_suffix(end).is_some_and(|k| list().contains(k)))
    })
}

fn is_relation(key: &str) -> bool {
    RELATION_WORDS.contains(&key) || RELATION_PARTS.iter().any(|part| key.contains(part))
}

/// "my doctor", "unsere neue Nachbarin" anywhere in the message.
fn speaks_of_own_people(words: &[Word]) -> bool {
    words.iter().enumerate().any(|(i, w)| {
        OWN_WORDS.contains(&w.key.as_str())
            && words[i + 1..]
                .iter()
                .take(RELATION_REACH)
                .any(|next| is_relation(&next.key))
    })
}

/// The words before the name make it a private person's.
fn led_in_as_private(words: &[Word], from: usize, count: usize) -> bool {
    let Some(before) = from.checked_sub(1).map(|i| &words[i]) else {
        return false;
    };
    let key = before.key.as_str();
    if GREETINGS.contains(&key) || FORMS_OF_ADDRESS.contains(&key) || key == "i'm" {
        return true;
    }
    if from >= 2
        && INTRODUCTIONS
            .iter()
            .any(|(a, b)| *a == words[from - 2].key && *b == key)
    {
        return true;
    }
    if count > 1 {
        return false;
    }
    // A single name right after another capitalised word is somebody's surname ("Sabine Mozart"),
    // unless that word only starts the sentence ("Was Mozart German?").
    let starts_sentence = from == 1 || before.gap.contains(['.', '!', '?', ':', '\n']);
    TITLES.contains(&key) || before.capital && joins(&words[from].gap) && !starts_sentence
}

/// Ranges (UTF-16) of the names that may stay readable. `names` are the ranges of the model's name
/// findings. Empty as soon as one listed name stands for a private person: then the others in the
/// message may well be the same person again.
pub(crate) fn readable_ranges(text: &str, names: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let words = words(&with_article_names(text));
    if names.is_empty() || speaks_of_own_people(&words) {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < words.len() {
        let Some(count) = listed_at(&words, i) else {
            i += 1;
            continue;
        };
        let (start, end) = (words[i].start, words[i + count - 1].end);
        if led_in_as_private(&words, i, count) {
            return Vec::new();
        }
        // Part of a longer name ("Albert Einstein Müller", "Anna Mozart"): not the famous person.
        let longer = names.iter().any(|&(s, e)| {
            let inside = s >= start && e <= end;
            !inside && s <= end + 1 && e + 1 >= start
        });
        if longer {
            return Vec::new();
        }
        out.push((start, end));
        i += count;
    }
    out
}
