//! The data of the picture that stands on the card of a chat in the timeline.
//!
//! Owns what a model is asked for (instruction and tool) and the check of what it gave: known fields only,
//! words cut at a word boundary, and no number that the text does not state. A caller makes the model call,
//! books it and stores the result; this crate has no network, no clock and no logging, so the words of a chat
//! pass through it in memory only. The forms are those of `shared/config/answer_picture.schema.json`, which
//! the web app draws. Specification: `specifications/features/assistant-answer-composition`.

mod numbers;
mod schema;

use std::{fmt, sync::LazyLock};

use serde_json::{Map, Value};

static FORMS: LazyLock<Value> = LazyLock::new(|| {
    embedded(include_str!(
        "../../../shared/config/answer_picture.schema.json"
    ))
});
static RUN: LazyLock<Value> = LazyLock::new(|| {
    embedded(include_str!(
        "../../../shared/config/answer_picture_run.json"
    ))
});

const MAX_TITLE_CHARS: usize = 40;
/// The field of a number that is drawn as bars.
const BARS: &str = "compared";
/// Fields that say how a picture is drawn; they state nothing about the world.
const NOT_A_FACT: [&str; 5] = ["template", "lang", "emoji", "ground", "kind"];

/// Both files are compiled in and covered by the tests; without them every card is refused, never a panic.
fn embedded(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or(Value::Null)
}

/// Why a title or a picture is not used. Never carries words of the chat, so it may be logged.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// The model's arguments hold no usable title.
    NoTitle,
    /// The picture names no known template.
    UnknownTemplate,
    /// A needed field is missing or does not fit its form.
    DoesNotFit,
    /// A needed field shows a number that the text does not state.
    UnknownNumber,
    /// A needed field shows the placeholder of a private detail.
    Placeholder,
    /// The big words are too long for the picture; half an answer is worse than none.
    BigWordsCut,
    /// The big words only say the chat's title again; they have to be the answer.
    TitleRepeated,
}

impl fmt::Display for Reason {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(match self {
            Self::NoTitle => "no_title",
            Self::UnknownTemplate => "unknown_template",
            Self::DoesNotFit => "does_not_fit",
            Self::UnknownNumber => "unknown_number",
            Self::Placeholder => "placeholder",
            Self::BigWordsCut => "big_words_cut",
            Self::TitleRepeated => "title_repeated",
        })
    }
}

impl std::error::Error for Reason {}

/// The tool a model must call to give a chat its card.
#[derive(Clone, Copy, Debug)]
pub struct Tool {
    /// Name of the tool.
    pub name: &'static str,
    /// What the tool is for, for the model.
    pub description: &'static str,
    /// JSON schema of its arguments. The file asks for the template first; a caller keeps that order with the
    /// `preserve_order` feature of `serde_json`, which this crate leaves to it because it changes a whole build.
    pub input_schema: &'static Value,
}

/// A checked card.
#[derive(Clone, Debug, PartialEq)]
pub struct Card {
    /// The short title, without quotation marks and without a full stop.
    pub title: String,
    /// The picture as it may be stored, or none.
    pub picture: Option<Value>,
    /// Why a picture that the model gave is not there.
    pub left_out: Option<Reason>,
}

/// The system instruction for one finished chat.
pub fn instruction() -> &'static str {
    RUN["system"].as_str().unwrap_or_default()
}

/// The tool that goes with [`instruction`].
pub fn tool() -> Tool {
    let tool = &RUN["tool"];
    Tool {
        name: tool["name"].as_str().unwrap_or_default(),
        description: tool["description"].as_str().unwrap_or_default(),
        input_schema: &tool["input_schema"],
    }
}

/// Check the arguments of [`tool`]. `chat_text` is everything the model was shown of the chat.
///
/// A picture that is not usable costs only the picture, not the title.
///
/// # Errors
/// Without a usable title there is no card.
pub fn card(arguments: &Value, language: &str, chat_text: &str) -> Result<Card, Reason> {
    let title = arguments["title"]
        .as_str()
        .map(clean_title)
        .unwrap_or_default();
    if title.is_empty() {
        return Err(Reason::NoTitle);
    }
    let known = numbers::stated(chat_text);
    refused_words(&Value::String(title.clone()), &known).map_or(Ok(()), Err)?;
    let (picture, left_out) = match arguments.get("picture") {
        None | Some(Value::Null) => (None, None),
        Some(data) => match picture(data, language, chat_text) {
            Ok(data) if repeats(&data[big_words(&data)], &title) => {
                (None, Some(Reason::TitleRepeated))
            }
            Ok(data) => (Some(data), None),
            Err(reason) => (None, Some(reason)),
        },
    };
    Ok(Card {
        title,
        picture,
        left_out,
    })
}

/// Check the data of one picture against its form and against the text it was made from.
///
/// An optional field that is wrong is left out; nothing is ever filled in. The language is set here, because
/// a model is never asked for it.
///
/// # Errors
/// A template that is not known, big words that would have to be cut, or a needed field that is missing,
/// does not fit or states something else.
pub fn picture(data: &Value, language: &str, known_text: &str) -> Result<Value, Reason> {
    let form = data["template"]
        .as_str()
        .and_then(|name| {
            FORMS["oneOf"]
                .as_array()?
                .iter()
                .find(|form| form["title"] == name)
        })
        .ok_or(Reason::UnknownTemplate)?;
    let Value::Object(mut fields) = schema::shorten(data, form) else {
        return Err(Reason::DoesNotFit);
    };
    let big = big_words(data);
    if fields.get(big).is_some_and(|words| *words != data[big]) {
        return Err(Reason::BigWordsCut);
    }
    let fits = schema::fits(&Value::from(language), &form["properties"]["lang"]);
    fields.insert(
        "lang".into(),
        Value::from(if fits { language } else { "en" }),
    );
    let known = numbers::stated(known_text);
    for name in fields.keys().cloned().collect::<Vec<_>>() {
        if let Some(reason) = refused_field(&name, &fields, form, &known) {
            if schema::required(form).any(|needed| needed == name) {
                return Err(reason);
            }
            fields.remove(&name);
        }
    }
    let data = Value::Object(fields);
    schema::fits(&data, form)
        .then_some(data)
        .ok_or(Reason::DoesNotFit)
}

/// The field a picture shows huge.
fn big_words(picture: &Value) -> &'static str {
    match picture["template"].as_str() {
        Some("number") => "value",
        Some("fact" | "yesno") => "answer",
        _ => "title",
    }
}

/// Whether the big words hold nothing that the title does not say already, whatever the order and case.
fn repeats(big: &Value, title: &str) -> bool {
    let words = |text: &str| -> Vec<String> {
        text.split(|letter: char| !letter.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(str::to_lowercase)
            .collect()
    };
    let said = words(title);
    big.as_str()
        .is_some_and(|big| words(big).iter().all(|word| said.contains(word)))
}

fn refused_field(
    name: &str,
    fields: &Map<String, Value>,
    form: &Value,
    known: &[String],
) -> Option<Reason> {
    let value = &fields[name];
    if !schema::fits(value, &form["properties"][name]) {
        return Some(Reason::DoesNotFit);
    }
    if NOT_A_FACT.contains(&name) {
        return None;
    }
    if name == BARS && !bars_are_stated(value, known) {
        return Some(Reason::UnknownNumber);
    }
    refused_words(value, known)
}

/// Whether the text states the number on every bar, and each bar has the length of its number.
fn bars_are_stated(bars: &Value, known: &[String]) -> bool {
    bars.as_array().into_iter().flatten().all(|bar| {
        let length = bar["v"].as_f64().map(|length| length.to_string());
        bar["text"]
            .as_str()
            .zip(length)
            .is_some_and(|(label, length)| numbers::bar_known(label, &length, known))
    })
}

/// Look at every word and number that a value shows.
fn refused_words(value: &Value, known: &[String]) -> Option<Reason> {
    match value {
        Value::Object(fields) => fields
            .iter()
            .filter(|(name, _)| !NOT_A_FACT.contains(&name.as_str()))
            .find_map(|(_, item)| refused_words(item, known)),
        Value::Array(items) => items.iter().find_map(|item| refused_words(item, known)),
        Value::String(text) if shows_placeholder(text) => Some(Reason::Placeholder),
        Value::String(text) => (!numbers::all_known(text, known)).then_some(Reason::UnknownNumber),
        Value::Number(number) => {
            let text = number
                .as_f64()
                .map(|number| number.to_string())
                .unwrap_or_default();
            (!numbers::plain_known(&text, known)).then_some(Reason::UnknownNumber)
        }
        Value::Bool(_) | Value::Null => None,
    }
}

/// Private details are replaced before a chat leaves the device, by capitals in square brackets: `[NAME_1]`.
fn shows_placeholder(text: &str) -> bool {
    text.split('[').skip(1).any(|rest| {
        rest.split_once(']').is_some_and(|(inner, _)| {
            inner.chars().any(|letter| letter.is_ascii_uppercase())
                && inner.chars().all(|letter| {
                    letter.is_ascii_uppercase()
                        || letter.is_ascii_digit()
                        || matches!(letter, '_' | '-' | ' ')
                })
        })
    })
}

fn clean_title(title: &str) -> String {
    let words = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let bare = words.trim_matches(|letter: char| {
        letter.is_whitespace() || matches!(letter, '"' | '“' | '”' | '„' | '«' | '»' | '.')
    });
    schema::cut(bare, MAX_TITLE_CHARS)
}
