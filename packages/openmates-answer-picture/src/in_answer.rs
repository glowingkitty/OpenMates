//! The way of a picture that the answering model writes itself, within its own answer.
//!
//! The data comes after the short answer: one fenced block with the language tag `answer_picture` and one
//! JSON object in it. Longer details may follow it. This module writes the instruction for that from the same rules and forms as the separate
//! call, and takes the block out of the text again, also while the answer is still being written. What it
//! returns is untrusted: [`crate::picture`] decides whether it is shown. Nobody ever sees the block itself.

use serde_json::Value;
use std::fmt::Write as _;

use crate::schema;

/// Start of the line that opens the block.
const OPENING: &str = "```answer_picture";
/// More than any picture needs; a longer block counts as missing.
const MAX_DATA_CHARS: usize = 12_000;

/// A finished answer without its block.
#[derive(Clone, Debug, PartialEq)]
pub struct Written {
    /// The answer before the block. Only this is spoken.
    pub text: String,
    /// What the answer adds after the block; empty when nothing follows.
    pub details: String,
    /// The data of the picture, not checked yet. None when it is missing, broken or there is more than one.
    pub picture: Option<Value>,
}

/// What a model is told so that it writes the data of its picture with its answer.
pub fn instruction_in_answer() -> String {
    instruction(
        "write the data of one picture for the card of this chat into your last message. An app reads it; the \
         person never sees it, so do not mention it. It stands right after the short answer, and longer details, \
         if there are any, follow after it",
    )
}

/// The same for an answer that is spoken as a whole: nothing may follow the data, because the voice ends with
/// the answer's last word and never waits for the picture.
pub fn instruction_after_answer() -> String {
    instruction(
        "end your last message with the data of one picture for the card of this chat. An app reads it; the \
         person never sees it, so do not mention it. It is the very last thing you write",
    )
}

/// `place` says where in the answer the block stands.
fn instruction(place: &str) -> String {
    let rules = crate::instruction()
        .split_once("\n\nPicture: ")
        .map(|(_, rules)| rules.replace("leave out `picture`", "leave out the block"))
        .unwrap_or_default();
    let mut out = format!(
        "When you have finished a request, {place}: one block that starts with a line {OPENING} and ends with a line ```, with one JSON object \
         on one line in it. No such block in a message that is followed by further work. It never changes what \
         you do or how you answer.\n\nThe picture: {rules}\n\nThe forms. Fields with * are needed, the number \
         is the most letters or entries.\n"
    );
    for form in crate::tool().input_schema["properties"]["picture"]["anyOf"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let name = &form["properties"]["template"]["const"];
        let about = form["description"].as_str().unwrap_or_default();
        let _ = writeln!(out, "{{\"template\":{name}, …}} {about}");
        list_fields(&mut out, form, "  ");
    }
    out
}

/// One line for each field: name, size and what belongs into it.
fn list_fields(out: &mut String, form: &Value, indent: &str) {
    for (name, field) in form["properties"].as_object().into_iter().flatten() {
        if name == "template" {
            continue;
        }
        let needed = if schema::required(form).any(|n| n == name.as_str()) {
            "*"
        } else {
            ""
        };
        let about = field["description"].as_str().unwrap_or_default();
        let size = if let Some(value) = field.get("const") {
            format!("always {value}")
        } else if let Some(values) = field["enum"].as_array() {
            let values: Vec<String> = values.iter().map(Value::to_string).collect();
            values.join(" or ")
        } else {
            match field["type"].as_str() {
                Some("array") => format!("list of {} to {}", field["minItems"], field["maxItems"]),
                Some("number") => "a number".to_owned(),
                _ => format!("text {}", field["maxLength"]),
            }
        };
        let _ = writeln!(out, "{indent}{name}{needed} ({size}) {about}");
        if field.get("items").is_some() {
            list_fields(out, &field["items"], &format!("{indent}  "));
        }
    }
}

/// Take the block out of a finished answer. All other text stays, whatever the data is like.
pub fn split_answer(answer: &str) -> Written {
    let parts = parts(answer);
    let picture = match parts.blocks[..] {
        [data] if data.chars().count() <= MAX_DATA_CHARS => serde_json::from_str::<Value>(data)
            .ok()
            .filter(Value::is_object),
        _ => None,
    };
    let (first, details) = parts.texts.split_first().unwrap_or((&"", &[]));
    Written {
        // Without a block the answer stays exactly as it was written.
        text: if parts.blocks.is_empty() {
            (*first).to_owned()
        } else {
            first.trim_end().to_owned()
        },
        details: joined(details).trim().to_owned(),
        picture,
    }
}

/// The part of an answer that may be shown while it is still being written: without the block and without the
/// beginning of a line that may become its first one. A longer answer only ever adds to what was shown before.
pub fn shown_while_writing(answer: &str) -> String {
    let mut parts = parts(answer);
    if let Some(last) = parts.texts.last_mut() {
        let line = last.rfind('\n').map_or(0, |at| at + 1);
        if OPENING.starts_with(&last[line..]) {
            *last = &last[..line];
        }
    }
    joined(&parts.texts)
}

/// The whole text of a finished answer as it is shown; continues what [`shown_while_writing`] gave.
pub fn shown_when_finished(answer: &str) -> String {
    joined(&parts(answer).texts)
}

/// An answer cut at its blocks. A block without an end goes to the end of the answer.
struct Parts<'a> {
    texts: Vec<&'a str>,
    blocks: Vec<&'a str>,
}

fn parts(answer: &str) -> Parts<'_> {
    let (mut texts, mut blocks) = (Vec::new(), Vec::new());
    let mut rest = answer;
    while let Some(start) = block_start(rest) {
        texts.push(&rest[..start]);
        let inner = &rest[start + OPENING.len()..];
        let (data, after) = block_end(inner).unwrap_or((inner, ""));
        blocks.push(data);
        rest = after.trim_start_matches(['\n', '\r']);
    }
    texts.push(rest);
    Parts { texts, blocks }
}

/// Texts around the blocks as paragraphs of their own.
fn joined(texts: &[&str]) -> String {
    let mut out = String::new();
    for text in texts.iter().filter(|text| !text.is_empty()) {
        if out.ends_with('\n') && !out.ends_with("\n\n") {
            out.push('\n');
        }
        out.push_str(text);
    }
    out
}

/// Where the first line that opens a block begins.
fn block_start(answer: &str) -> Option<usize> {
    answer.match_indices(OPENING).map(|(at, _)| at).find(|at| {
        let line_start = *at == 0 || answer[..*at].ends_with('\n');
        let after = &answer[at + OPENING.len()..];
        line_start && after.chars().next().is_none_or(char::is_whitespace)
    })
}

/// The data of an opened block and what follows the line that closes it.
fn block_end(inner: &str) -> Option<(&str, &str)> {
    let mut at = 0;
    for line in inner.split_inclusive('\n') {
        let end = at + line.len();
        if let Some(data) = inner[..end].trim_end().strip_suffix("```")
            && !line.trim().is_empty()
        {
            return Some((data.trim(), &inner[end..]));
        }
        at = end;
    }
    None
}
