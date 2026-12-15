//! File view of a Project edit: turns the unified diff of an assistant's
//! ```diff:<path>``` code block into numbered lines of the REAL file, so no shell
//! ever shows raw diff text (shared core; the web Worker and Apple UniFFI shells
//! only render the lines). Spec: projects.agentic.files-as-code-embeds (owner
//! decision 5 Dec: preview scrolled to the change with a few context lines, real
//! line numbers, green added and red removed lines; fullscreen shows the whole file).

use serde::Serialize;

/// What one line of the file view is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffLineKind {
    /// Unchanged line of the file.
    Context,
    /// Line the edit added (shown green).
    Added,
    /// Line the edit removed (shown red, numbered in the old file).
    Removed,
    /// Skipped unchanged lines between two hunks (shown as a gap marker).
    Gap,
}

/// One rendered line: its kind, its number in the old and the new file, and its
/// text without the diff marker. Context lines carry both numbers, added lines
/// only `new_line`, removed lines only `old_line`, gaps neither.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DiffFileLine {
    /// Line kind.
    pub kind: DiffLineKind,
    /// Number in the file before the edit (1-based).
    pub old_line: Option<u32>,
    /// Number in the file after the edit (1-based).
    pub new_line: Option<u32>,
    /// The line's text, without the leading ` `, `+` or `-`.
    pub text: String,
}

/// Lines a preview shows before and after the first changed block at least.
pub const PREVIEW_MIN_CONTEXT: usize = 1;
/// Lines a preview window aims for, so a one-line change still shows its surroundings.
pub const PREVIEW_TARGET_LINES: usize = 7;
const PREVIEW_MAX_CONTEXT: usize = 3;

fn hunk_start(header: &str) -> Option<(u32, u32)> {
    // "@@ -a[,b] +c[,d] @@ ..." — only the two start numbers matter here.
    let rest = header.strip_prefix("@@")?.trim_start();
    let mut parts = rest.split_whitespace();
    let old = parts.next()?.strip_prefix('-')?;
    let new = parts.next()?.strip_prefix('+')?;
    let start = |range: &str| range.split(',').next()?.parse::<u32>().ok();
    // "+c,0" (nothing in the new file) means the hunk sits AFTER line c.
    let new_start = start(new)? + u32::from(new.split(',').nth(1) == Some("0"));
    Some((start(old)?, new_start))
}

fn line(
    kind: DiffLineKind,
    old_line: Option<u32>,
    new_line: Option<u32>,
    text: &str,
) -> DiffFileLine {
    DiffFileLine {
        kind,
        old_line,
        new_line,
        text: text.to_owned(),
    }
}

/// Every hunk of `patch` as file lines, with a [`DiffLineKind::Gap`] between
/// hunks. File headers (`---`, `+++`, `diff`, `index`) and `\ No newline` notes
/// are dropped. A still-streaming patch is fine: a partial last hunk yields the
/// lines received so far, and a trailing partial line is kept as typed.
/// Lines before the first `@@` header (no numbers known yet) are not shown.
#[must_use]
pub fn diff_file_lines(patch: &str) -> Vec<DiffFileLine> {
    positioned_lines(patch)
        .into_iter()
        .map(|(entry, _)| entry)
        .collect()
}

/// [`diff_file_lines`] plus, per line, the new-file line it sits before or on:
/// a removed line precedes the new-file line its hunk had reached, counted from
/// the hunk's own `@@` header (also when the hunk starts with removed lines).
fn positioned_lines(patch: &str) -> Vec<(DiffFileLine, u32)> {
    let mut lines = Vec::new();
    let mut numbers: Option<(u32, u32)> = None;
    for raw in patch.lines() {
        if raw.starts_with("@@") {
            if let Some(start) = hunk_start(raw) {
                if numbers.is_some() {
                    lines.push((line(DiffLineKind::Gap, None, None, ""), 0));
                }
                numbers = Some(start);
            }
            continue;
        }
        let Some((old, new)) = numbers.as_mut() else {
            continue;
        };
        if raw.starts_with("+++") || raw.starts_with("---") || raw.starts_with('\\') {
            continue;
        }
        match raw.chars().next() {
            Some('+') => {
                lines.push((line(DiffLineKind::Added, None, Some(*new), &raw[1..]), *new));
                *new += 1;
            }
            Some('-') => {
                lines.push((
                    line(DiffLineKind::Removed, Some(*old), None, &raw[1..]),
                    *new,
                ));
                *old += 1;
            }
            // Context; models sometimes drop the leading space of a context line.
            _ => {
                let text = raw.strip_prefix(' ').unwrap_or(raw);
                lines.push((
                    line(DiffLineKind::Context, Some(*old), Some(*new), text),
                    *new,
                ));
                *old += 1;
                *new += 1;
            }
        }
    }
    lines
}

fn is_change(line: &DiffFileLine) -> bool {
    matches!(line.kind, DiffLineKind::Added | DiffLineKind::Removed)
}

/// The preview window of a card: the first block of changed lines with a few
/// unchanged lines before and after it (at least [`PREVIEW_MIN_CONTEXT`], more
/// when the block is short), never crossing into another hunk. Before the first
/// changed line has streamed, the received context lines are returned.
#[must_use]
pub fn diff_preview_window(lines: &[DiffFileLine]) -> Vec<DiffFileLine> {
    let Some(first) = lines.iter().position(is_change) else {
        return lines
            .iter()
            .take_while(|l| l.kind != DiffLineKind::Gap)
            .cloned()
            .collect();
    };
    let mut last = first;
    while last + 1 < lines.len() && is_change(&lines[last + 1]) {
        last += 1;
    }
    let block = last - first + 1;
    let context = (PREVIEW_TARGET_LINES.saturating_sub(block) / 2)
        .clamp(PREVIEW_MIN_CONTEXT, PREVIEW_MAX_CONTEXT);
    let hunk_start = lines[..first]
        .iter()
        .rposition(|l| l.kind == DiffLineKind::Gap)
        .map_or(0, |g| g + 1);
    let hunk_end = lines[last..]
        .iter()
        .position(|l| l.kind == DiffLineKind::Gap)
        .map_or(lines.len(), |g| last + g);
    let start = first.saturating_sub(context).max(hunk_start);
    let end = (last + 1 + context).min(hunk_end);
    lines[start..end].to_vec()
}

/// The whole file after the edit with the changes in place: `new_text` is the
/// saved file, numbered from 1; lines the patch added are marked added, removed
/// lines are inserted red before the line that followed them. Returns `None`
/// when the patch does not describe `new_text` (an added or context line differs
/// from the file at its number), so the caller falls back to [`diff_file_lines`].
#[must_use]
pub fn full_file_with_changes(new_text: &str, patch: &str) -> Option<Vec<DiffFileLine>> {
    let hunks = positioned_lines(patch);
    let file: Vec<&str> = new_text.lines().collect();
    // Removed lines keyed by the new-file line they precede; added new-file lines.
    let mut removed_before: std::collections::BTreeMap<u32, Vec<&DiffFileLine>> =
        Default::default();
    let mut added = std::collections::BTreeSet::new();
    for (entry, position) in &hunks {
        match entry.kind {
            DiffLineKind::Gap => {}
            DiffLineKind::Removed => removed_before.entry(*position).or_default().push(entry),
            DiffLineKind::Added | DiffLineKind::Context => {
                let number = entry.new_line?;
                if file.get(number as usize - 1).map(|text| text.trim_end())
                    != Some(entry.text.trim_end())
                {
                    return None;
                }
                if entry.kind == DiffLineKind::Added {
                    added.insert(number);
                }
            }
        }
    }
    let mut result =
        Vec::with_capacity(file.len() + removed_before.values().map(Vec::len).sum::<usize>());
    // Old-file numbers of unchanged lines follow from the running offset.
    let mut offset: i64 = 0;
    for (index, text) in file.iter().enumerate() {
        let number = index as u32 + 1;
        for gone in removed_before.remove(&number).unwrap_or_default() {
            result.push(gone.clone());
            offset += 1;
        }
        if added.contains(&number) {
            result.push(line(DiffLineKind::Added, None, Some(number), text));
            offset -= 1;
        } else {
            let old = u32::try_from(i64::from(number) + offset).ok();
            result.push(line(DiffLineKind::Context, old, Some(number), text));
        }
    }
    // Lines removed at the very end of the file.
    for gone in removed_before.into_values().flatten() {
        result.push(gone.clone());
    }
    Some(result)
}
