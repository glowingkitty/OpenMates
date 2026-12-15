//! Search source text in native Project documents, sheets and slides.
//! The extractors read stored content only and do not resolve media references.
use super::HostedHead;
use crate::client::live::{LiveItemKind, stored_form::kind_of_embed_type};
use crate::client::shared_items::{ElementContent, parse_deck_markup};
use crate::work::projects::{doc_html::searchable_paragraphs, file_text_content::table_line_cells};
use serde_json::{Value, json};

pub(super) fn extract(head: &HostedHead) -> Option<Vec<(Value, String)>> {
    let kind = kind_of_embed_type(head.field("type")?.as_str()?)?;
    let text = head.text().ok()?;
    match kind {
        LiveItemKind::Doc => Some(
            searchable_paragraphs(text)
                .into_iter()
                .enumerate()
                .map(|(index, text)| (json!({"kind": "paragraph", "number": index + 1}), text))
                .collect(),
        ),
        LiveItemKind::Sheet => Some(sheet_cells(text)),
        LiveItemKind::Deck => Some(slides(text)),
        LiveItemKind::Code => None,
    }
}

fn sheet_cells(table: &str) -> Vec<(Value, String)> {
    let mut lines = table.lines().filter(|line| !line.trim().is_empty());
    let Some(header) = lines
        .next()
        .filter(|line| line.trim_start().starts_with('|'))
    else {
        return Vec::new();
    };
    let width = table_line_cells(header).len();
    if lines.next().is_none() {
        return Vec::new();
    }
    lines
        .take_while(|line| line.trim_start().starts_with('|'))
        .enumerate()
        .flat_map(|(row, line)| {
            table_line_cells(line)
                .into_iter()
                .take(width)
                .enumerate()
                .filter_map(move |(column, text)| {
                    (!text.is_empty()).then(|| {
                        (
                            json!({"kind": "cell", "row": row + 1, "column": column + 1}),
                            text,
                        )
                    })
                })
        })
        .collect()
}

fn slides(markup: &str) -> Vec<(Value, String)> {
    let Ok(deck) = parse_deck_markup(markup) else {
        return Vec::new();
    };
    deck.slides
        .into_iter()
        .enumerate()
        .flat_map(|(slide, model)| {
            model.elements.into_iter().filter_map(move |element| {
                let text = match element.content {
                    ElementContent::Plain(text) | ElementContent::Label(text) => text,
                    ElementContent::RichText(text) => searchable_paragraphs(&text).join(" "),
                    ElementContent::Items(items) => items
                        .into_iter()
                        .map(|item| item.text)
                        .collect::<Vec<_>>()
                        .join(" "),
                    ElementContent::Empty | ElementContent::Verbatim(_) => return None,
                };
                Some((json!({"kind": "slide", "number": slide + 1}), text))
            })
        })
        .collect()
}
