//! Synchronous PII detection of the web composer: regex patterns, URL and
//! coding-identifier exclusion, exclusions by stable id, disabled categories and
//! user-defined personal data entries; embed references are never matched.
//! Port of `detectPII` in
//! `piiDetectionService.ts` (UTF-16 offsets, TS-bug-compatible overlap rules).
//! spec: specifications/features/pii-protection#pii.composer.detect-redact-exclude
use super::embed_refs::{embed_reference_ranges, overlaps_any};
use super::pii_table::{category, fit, patterns, secret_suffix, valid};
use super::protocol;
use super::utf16::{Utf16Index, WS_CLASS, index_of, js_trim, len16, units};
use regex::Regex;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

const MIN_PII_TEXT_LENGTH: usize = 6;
/// Categories whose matches `neverFlag` may never suppress.
pub(crate) const MANDATORY_CATEGORIES: &[&str] =
    &["api_keys", "generic_secrets", "private_keys", "jwt_tokens"];

/// One detected span; `text[start..end]` (UTF-16) is the matched text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Match {
    /// `PIIType`.
    pub kind: String,
    /// UTF-16 start offset.
    pub start: usize,
    /// UTF-16 end offset (exclusive; personal-data matches may exceed the text like the TS original).
    pub end: usize,
    /// Replacement placeholder.
    pub placeholder: String,
    /// Stable id (`pii-TYPE-start`, `pii-PERSONAL_DATA-<entry>-start`).
    pub id: String,
}

/// A user-defined personal data entry (`PersonalDataForDetection`).
#[derive(Clone, Debug)]
pub(crate) struct PersonalEntry {
    id: String,
    text_to_hide: String,
    replace_with: String,
    additional: Vec<String>,
    kind: String,
}

/// Detection options (`PIIDetectionOptions`).
#[derive(Clone, Debug, Default)]
pub(crate) struct Options {
    /// Match ids the user excluded.
    pub excluded_ids: HashSet<String>,
    /// Disabled settings categories.
    pub disabled_categories: HashSet<String>,
    /// Texts (trimmed, lowercased) the user never wants flagged (`neverFlag`).
    never_flag: Vec<String>,
    entries: Vec<PersonalEntry>,
    /// Names of well-known people may stay readable (`known_people.rs`); off unless asked for.
    pub known_people_stay_visible: bool,
}

impl Options {
    /// Whether `category` is skipped; secret categories never are, so a stored
    /// `false` for them has no effect.
    pub(crate) fn is_disabled(&self, category: &str) -> bool {
        !MANDATORY_CATEGORIES.contains(&category) && self.disabled_categories.contains(category)
    }

    /// Options with only disabled categories (internal callers).
    pub(crate) fn with_disabled(categories: &[&str]) -> Self {
        Self {
            disabled_categories: categories.iter().map(|c| (*c).to_string()).collect(),
            ..Self::default()
        }
    }

    /// Same options without exclusions (`{...options, excludedIds: undefined}`).
    pub(crate) fn without_exclusions(&self) -> Self {
        Self {
            excluded_ids: HashSet::new(),
            never_flag: Vec::new(),
            ..self.clone()
        }
    }

    /// The strictest check of the same text: every category on, nothing excluded or never flagged.
    pub(crate) fn strictest(&self) -> Self {
        Self {
            disabled_categories: HashSet::new(),
            ..self.without_exclusions()
        }
    }

    /// True when `text` (trimmed, case-insensitive) equals a `neverFlag` entry.
    pub(crate) fn is_never_flag(&self, text: &str) -> bool {
        !self.never_flag.is_empty() && self.never_flag.contains(&js_trim(text).to_lowercase())
    }

    /// The configured replacement tokens (`knownCustomPlaceholderRanges` input).
    pub(crate) fn replacement_tokens(&self) -> impl Iterator<Item = &str> {
        self.entries
            .iter()
            .map(|e| e.replace_with.as_str())
            .filter(|t| !t.is_empty())
    }

    /// Parses the JSON `options` object of the unit protocol.
    ///
    /// # Errors
    /// `protocol` when a member has the wrong type.
    pub(crate) fn from_json(value: Option<&Value>) -> Result<Self, String> {
        let Some(value) = value.filter(|v| !v.is_null()) else {
            return Ok(Self::default());
        };
        let strings = |key: &str| -> Result<HashSet<String>, String> {
            match value.get(key) {
                None | Some(Value::Null) => Ok(HashSet::new()),
                Some(Value::Array(items)) => items
                    .iter()
                    .map(|i| i.as_str().map(str::to_string).ok_or_else(|| protocol(())))
                    .collect(),
                Some(_) => Err(protocol(())),
            }
        };
        let mut entries = Vec::new();
        match value.get("personalDataEntries") {
            None | Some(Value::Null) => {}
            Some(Value::Array(items)) => {
                for item in items {
                    let text =
                        |key: &str| item.get(key).and_then(Value::as_str).map(str::to_string);
                    let additional = match item.get("additionalTexts") {
                        None | Some(Value::Null) => Vec::new(),
                        Some(Value::Array(list)) => list
                            .iter()
                            .filter_map(|t| t.as_str().map(str::to_string))
                            .collect(),
                        Some(_) => return Err(protocol(())),
                    };
                    entries.push(PersonalEntry {
                        id: text("id").ok_or_else(|| protocol(()))?,
                        text_to_hide: text("textToHide").unwrap_or_default(),
                        replace_with: text("replaceWith").ok_or_else(|| protocol(()))?,
                        additional,
                        kind: text("type").unwrap_or_else(|| "EMAIL".to_string()),
                    });
                }
            }
            Some(_) => return Err(protocol(())),
        }
        let never_flag = match value.get("neverFlag") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(items)) => items
                .iter()
                .map(|i| {
                    i.as_str()
                        .map(|t| js_trim(t).to_lowercase())
                        .ok_or_else(|| protocol(()))
                })
                .collect::<Result<Vec<_>, _>>()?,
            Some(_) => return Err(protocol(())),
        };
        let known_people_stay_visible = match value.get("knownPeopleStayVisible") {
            None | Some(Value::Null) => false,
            Some(Value::Bool(on)) => *on,
            Some(_) => return Err(protocol(())),
        };
        Ok(Self {
            known_people_stay_visible,
            excluded_ids: strings("excludedIds")?,
            disabled_categories: strings("disabledCategories")?,
            never_flag,
            entries,
        })
    }
}

fn identifier_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i-u:\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{40,64}\b|\[[A-Z][A-Z0-9_]*\])")
            .expect("fixed identifier pattern compiles")
    })
}

fn url_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(&format!(r"https?://[^{WS_CLASS}]+")).expect("fixed url pattern compiles")
    })
}

fn overlaps_covered(covered: &[(usize, usize)], s: usize, e: usize) -> bool {
    covered
        .iter()
        .any(|&(rs, re)| (s >= rs && s < re) || (e > rs && e <= re) || (s <= rs && e >= re))
}

/// Successive non-overlapping matches like a JS global `exec` loop, after `fit` removed lookaheads.
fn scan(re: &Regex, kind: &str, text: &str) -> Vec<(usize, usize)> {
    let (mut found, mut pos) = (Vec::new(), 0);
    while pos <= text.len() {
        let Some(m) = re.find_at(text, pos) else {
            break;
        };
        match fit(kind, text, m.start(), m.end()) {
            Some(end) => {
                found.push((m.start(), end));
                pos = end;
            }
            None => pos = m.start() + text[m.start()..].chars().next().map_or(1, char::len_utf8),
        }
    }
    found
}

/// `detectPII(text, options)`.
pub(crate) fn detect(text: &str, options: &Options) -> Vec<Match> {
    if text.is_empty() || (len16(text) < MIN_PII_TEXT_LENGTH && options.entries.is_empty()) {
        return Vec::new();
    }
    let index = Utf16Index::new(text);
    // No pattern or personal-data match may touch an embed ref (an id; redacting
    // it makes the upload unresolvable). Same rule as the TS detector.
    let embeds = embed_reference_ranges(text, &index);
    let mut matches: Vec<Match> = Vec::new();
    let mut covered: Vec<(usize, usize)> = Vec::new();
    let mut counts: HashMap<&str, usize> = HashMap::new();
    if len16(text) >= MIN_PII_TEXT_LENGTH {
        let identifiers: Vec<(usize, usize)> = identifier_regex()
            .find_iter(text)
            .map(|m| (index.at(m.start()), index.at(m.end())))
            .collect();
        let urls: Vec<(usize, usize)> = url_regex()
            .find_iter(text)
            .map(|m| (index.at(m.start()), index.at(m.end())))
            .collect();
        for pattern in patterns() {
            if category(pattern.kind).is_some_and(|c| options.is_disabled(c)) {
                continue;
            }
            for (bs, be) in scan(&pattern.regex, pattern.kind, text) {
                let (s, e) = (index.at(bs), index.at(be));
                if pattern.kind == "PHONE" && identifiers.iter().any(|&(rs, re)| s < re && e > rs) {
                    continue;
                }
                if overlaps_any(&embeds, s, e)
                    || urls.iter().any(|&(zs, ze)| s >= zs && e <= ze)
                    || overlaps_covered(&covered, s, e)
                {
                    continue;
                }
                let matched = &text[bs..be];
                if !valid(pattern.kind, matched) {
                    continue;
                }
                let id = format!("pii-{}-{s}", pattern.kind);
                if options.excluded_ids.contains(&id) {
                    continue;
                }
                let count = counts.entry(pattern.kind).or_insert(0);
                *count += 1;
                matches.push(Match {
                    kind: pattern.kind.to_string(),
                    start: s,
                    end: e,
                    placeholder: format!(
                        "[{}_{}_{}]",
                        pattern.prefix,
                        count,
                        secret_suffix(matched)
                    ),
                    id,
                });
                covered.push((s, e));
            }
        }
    }
    personal_pass(text, options, &embeds, &mut matches, &mut covered);
    matches.sort_by_key(|m| m.start);
    if !options.never_flag.is_empty() {
        // Mandatory secrets and the user's own personal-data entries are never suppressed.
        let text16 = units(text);
        matches.retain(|m| {
            let mandatory = category(&m.kind).is_some_and(|c| MANDATORY_CATEGORIES.contains(&c));
            if mandatory || m.id.starts_with("pii-PERSONAL_DATA-") {
                return true;
            }
            let slice = &text16[m.start.min(text16.len())..m.end.min(text16.len())];
            !options.is_never_flag(&String::from_utf16_lossy(slice))
        });
    }
    matches
}

/// Phase 2: case-insensitive substring detection of user-defined entries (JS `toLowerCase` + `indexOf`).
fn personal_pass(
    text: &str,
    options: &Options,
    embeds: &[(usize, usize)],
    matches: &mut Vec<Match>,
    covered: &mut Vec<(usize, usize)>,
) {
    if options.entries.is_empty() {
        return;
    }
    let lower = units(&text.to_lowercase());
    for entry in &options.entries {
        let mut searches: Vec<&str> = Vec::new();
        if !js_trim(&entry.text_to_hide).is_empty() {
            searches.push(&entry.text_to_hide);
        }
        searches.extend(
            entry
                .additional
                .iter()
                .map(String::as_str)
                .filter(|t| !js_trim(t).is_empty()),
        );
        for search in searches {
            let needle = units(&search.to_lowercase());
            let width = len16(search);
            let mut from = 0;
            while from < lower.len() {
                let Some(at) = index_of(&lower, &needle, from) else {
                    break;
                };
                let (s, e) = (at, at + width);
                if !overlaps_covered(covered, s, e) && !overlaps_any(embeds, s, e) {
                    let id = format!("pii-PERSONAL_DATA-{}-{s}", entry.id);
                    if !options.excluded_ids.contains(&id) {
                        let placeholder = if entry.replace_with.starts_with('[') {
                            entry.replace_with.clone()
                        } else {
                            format!("[{}]", entry.replace_with)
                        };
                        matches.push(Match {
                            kind: entry.kind.clone(),
                            start: s,
                            end: e,
                            placeholder,
                            id,
                        });
                        covered.push((s, e));
                    }
                }
                from = at + width.max(1);
            }
        }
    }
}

/// Wire form of a match: no matched text, the page slices its own string.
pub(crate) fn match_json(m: &Match) -> Value {
    json!({"type": m.kind, "startIndex": m.start, "endIndex": m.end, "placeholder": m.placeholder, "id": m.id})
}

/// `{text, options?}` -> `[{type, startIndex, endIndex, placeholder, id}]`.
///
/// # Errors
/// `protocol` for a malformed payload.
pub fn detect_json(input: &str) -> Result<String, String> {
    let value: Value = serde_json::from_str(input).map_err(protocol)?;
    let text = value
        .get("text")
        .and_then(Value::as_str)
        .ok_or("protocol")?;
    let options = Options::from_json(value.get("options"))?;
    Ok(Value::Array(detect(text, &options).iter().map(match_json).collect()).to_string())
}
