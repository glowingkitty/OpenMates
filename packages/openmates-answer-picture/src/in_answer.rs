//! The way of a picture that the answering model writes itself, at the end of its own answer.
//!
//! The data is the last thing of the answer: one fenced block with the language tag `answer_picture` and one
//! JSON object in it. This module writes the instruction for that from the same rules and forms as the separate
//! call, and takes the block out of the text again, also while the answer is still being written. What it
//! returns is untrusted: [`crate::picture`] decides whether it is shown. Nobody ever sees the block itself.

use serde_json::Value;
use std::fmt::Write as _;

use crate::schema;

/// Start of the line that opens the block.
const OPENING: &str = "```answer_picture";
/// More than any picture needs; a longer block counts as missing.
const MAX_DATA_CHARS: usize = 12_000;

/// An answer without its block.
#[derive(Clone, Debug, PartialEq)]
pub struct Written<'a> {
    /// The answer as a person reads it.
    pub text: &'a str,
    /// The data of the picture, not checked yet. None when it is missing, broken or not at the end.
    pub picture: Option<Value>,
}

/// What a model is told so that it ends its answer with the data of its picture.
pub fn instruction_in_answer() -> String {
    let rules = crate::instruction()
        .split_once("\n\nPicture: ")
        .map(|(_, rules)| rules.replace("leave out `picture`", "leave out the block"))
        .unwrap_or_default();
    let mut out = format!(
        "When you have finished a request, end your last message with the data of one picture for the card of \
         this chat. An app reads it; the person never sees it, so do not mention it. It is the very last thing \
         you write: one block that starts with a line {OPENING} and ends with a line ```, with one JSON object \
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

/// Take the block out of a finished answer. Text after a block is a sign of a mix-up: then the data is not
/// used, and the answer ends before the block.
pub fn split_answer(answer: &str) -> Written<'_> {
    let Some(start) = block_start(answer) else {
        return Written {
            text: answer,
            picture: None,
        };
    };
    let rest = &answer[start + OPENING.len()..];
    let picture = rest
        .trim_end()
        .strip_suffix("```")
        .map(str::trim)
        .filter(|data| data.chars().count() <= MAX_DATA_CHARS)
        .and_then(|data| serde_json::from_str::<Value>(data).ok())
        .filter(Value::is_object);
    Written {
        text: answer[..start].trim_end(),
        picture,
    }
}

/// The part of an answer that may be shown while it is still being written: without the block and without the
/// beginning of a line that may become its first one.
pub fn shown_while_writing(answer: &str) -> &str {
    if let Some(start) = block_start(answer) {
        return answer[..start].trim_end();
    }
    let line = answer.rfind('\n').map_or(0, |at| at + 1);
    if !answer[line..].is_empty() && OPENING.starts_with(&answer[line..]) {
        &answer[..line]
    } else {
        answer
    }
}

/// Where the first line that opens a block begins.
fn block_start(answer: &str) -> Option<usize> {
    answer.match_indices(OPENING).map(|(at, _)| at).find(|at| {
        let line_start = *at == 0 || answer[..*at].ends_with('\n');
        let after = &answer[at + OPENING.len()..];
        line_start && after.chars().next().is_none_or(char::is_whitespace)
    })
}
