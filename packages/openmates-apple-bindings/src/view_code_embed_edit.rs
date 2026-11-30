//! The stored content of an edited code embed for the Apple shell (spec
//! `feature.embed-user-edits`, assertion `edit.next-version`). The core
//! (`openmates_sdk::work::code_edit_content`) keeps every field of the embed's
//! content object, replaces `code`, `line_count`, `content_hash` and
//! `version_number` and encodes it as TOON, like web `CodeEmbedFullscreen`.
//! The shell hands over the current content object (JSON or TOON) and commits
//! the result with `commitEmbedEdit`; it never writes the stored form itself.
use crate::view_embeds::EmbedEditError;

/// The TOON string to save when `code` replaces the code of the embed whose
/// content object is `current_content` (JSON or TOON), as version
/// `version_number`.
///
/// # Errors
/// `Validation { invalid_head }` when `current_content` is not an object,
/// `version_number` is below 1, or the encoder refuses a field.
#[uniffi::export]
pub fn code_embed_edit_content(
    current_content: String,
    code: String,
    version_number: i64,
) -> Result<String, EmbedEditError> {
    let invalid = || EmbedEditError::Validation {
        code: "invalid_head".to_owned(),
    };
    let version = u64::try_from(version_number)
        .ok()
        .filter(|version| *version >= 1)
        .ok_or_else(invalid)?;
    openmates_sdk::work::code_edit_content(&current_content, &code, version)
        .map(|content| content.as_str().to_owned())
        .map_err(|_| invalid())
}

/// The TOON string to save when cell (`data_row`, `col`; 0-based, data rows
/// after the header) of the sheet embed `current_content` becomes `value`, as
/// version `version_number`.
///
/// # Errors
/// `Validation { invalid_cell }` for a value with a pipe or line break or a
/// cell outside the table; `Validation { invalid_head }` when the content is
/// not a sheet object or `version_number` is below 1.
#[uniffi::export]
pub fn sheet_embed_edit_content(
    current_content: String,
    data_row: u32,
    col: u32,
    value: String,
    version_number: i64,
) -> Result<String, EmbedEditError> {
    let validation = |code: &str| EmbedEditError::Validation {
        code: code.to_owned(),
    };
    let version = u64::try_from(version_number)
        .ok()
        .filter(|version| *version >= 1)
        .ok_or_else(|| validation("invalid_head"))?;
    openmates_sdk::work::sheet_cell_edit_content(
        &current_content,
        data_row as usize,
        col as usize,
        &value,
        version,
    )
    .map(|content| content.as_str().to_owned())
    .map_err(|error| match error {
        openmates_sdk::Error::Invalid(_) => validation("invalid_cell"),
        _ => validation("invalid_head"),
    })
}

/// The edited document `html` cleaned and sanitized for saving (contenteditable
/// output normalised to the viewer's tags; scripts, handlers and unsafe URLs
/// removed). Call it before `doc_embed_edit_content`, which stays pure.
#[uniffi::export]
pub fn doc_embed_clean_html(html: String) -> String {
    openmates_sdk::work::clean_edited_document_html(&html)
}

/// The TOON string to save when the document embed `current_content` gets the
/// edited `html`, as version `version_number` (stale page/export artifacts are
/// dropped, the word count recomputed).
///
/// # Errors
/// `Validation { invalid_head }` when `current_content` is not an object,
/// `version_number` is below 1, or the encoder refuses a field.
#[uniffi::export]
pub fn doc_embed_edit_content(
    current_content: String,
    html: String,
    version_number: i64,
) -> Result<String, EmbedEditError> {
    let invalid = || EmbedEditError::Validation {
        code: "invalid_head".to_owned(),
    };
    let version = u64::try_from(version_number)
        .ok()
        .filter(|version| *version >= 1)
        .ok_or_else(invalid)?;
    openmates_sdk::work::doc_edit_content(&current_content, &html, version)
        .map(|content| content.as_str().to_owned())
        .map_err(|_| invalid())
}

/// `table` (markdown) with data cell (`data_row`, `col`; 0-based after the
/// header) replaced by `value`, for showing an edit before it is saved.
///
/// # Errors
/// `Validation { invalid_cell }` for a value with a pipe or line break or a
/// cell outside the table.
#[uniffi::export]
pub fn sheet_table_set_cell(
    table: String,
    data_row: u32,
    col: u32,
    value: String,
) -> Result<String, EmbedEditError> {
    openmates_sdk::work::set_markdown_table_cell(&table, data_row as usize, col as usize, &value)
        .map_err(|_| EmbedEditError::Validation {
            code: "invalid_cell".to_owned(),
        })
}

/// The evaluated cells of a sheet table: what web `evaluateSheet` returns.
#[derive(uniffi::Record)]
pub struct SheetEvaluatedRecord {
    /// Display text per cell, same shape as the input grid; failed formulas
    /// show their error code (`#DIV/0!`, `#REF!`, ...).
    pub values: Vec<Vec<String>>,
    /// The error code of a failed formula cell, else `None`.
    pub errors: Vec<Vec<Option<String>>>,
    /// Whether the raw cell is a formula (show its source when editing).
    pub formulas: Vec<Vec<bool>>,
}

/// Evaluate the formulas of a sheet table. `raw_grid` holds the DATA rows
/// only (the first row below the header is row 1), exactly as web passes
/// them to `evaluateSheet`.
#[uniffi::export]
pub fn sheet_evaluate(raw_grid: Vec<Vec<String>>) -> SheetEvaluatedRecord {
    let sheet = openmates_sdk::work::evaluate_sheet(&raw_grid);
    SheetEvaluatedRecord {
        values: sheet.display,
        errors: sheet.errors,
        formulas: sheet.is_formula,
    }
}
