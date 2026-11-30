//! Repair of an assistant-authored update diff into an exact unified diff.
//!
//! Models write correct hunk bodies but often wrong `@@` counts or line
//! numbers, or blank context lines without the leading space; the exact
//! applier refuses those, so a coding turn loops on `invalid_patch`. Here each
//! hunk's old lines (context and removals) are located verbatim in the base
//! text, and the headers are rebuilt from where they really are. Nothing is
//! guessed: a hunk whose old lines do not occur, occur ambiguously or touch a
//! final line without newline is refused. The repaired diff is what gets
//! applied and stored, so revision history replays exactly
//! (spec `feature.projects`, agentic coding file updates).

/// One hunk body as `(prefix, line)` rows, prefix `b' '`, `b'-'` or `b'+'`.
struct Hunk<'a> {
    stated_old_start: usize,
    rows: Vec<(u8, &'a str)>,
}

/// Rebuild `diff` (whose headers the caller already checked) against
/// `original`, or `None` when it cannot be located unambiguously.
pub(super) fn repair_patch(original: &str, diff: &str) -> Option<String> {
    if diff.contains('\0') || diff.contains('\r') {
        return None;
    }
    let mut rows: Vec<&str> = diff.split('\n').collect();
    if rows.last() == Some(&"") {
        rows.pop();
    }
    let (old_header, new_header) = (rows.first()?, rows.get(1)?);
    let hunks = parse_hunks(&rows[2..])?;
    let source: Vec<&str> = original.split_inclusive('\n').collect();
    let ends_with_newline = original.is_empty() || original.ends_with('\n');
    let lines: Vec<&str> = source
        .iter()
        .map(|row| row.strip_suffix('\n').unwrap_or(row))
        .collect();

    let mut out = format!("{old_header}\n{new_header}\n");
    let (mut cursor, mut offset) = (0usize, 0isize);
    for hunk in hunks {
        // A pure insertion has no anchor to verify; only exact diffs may add one.
        if hunk.rows.iter().all(|(k, _)| *k == b'+') {
            return None;
        }
        let stated = hunk.stated_old_start.saturating_sub(1);
        let (at, rows) = locate_exact(&hunk.rows, &lines, cursor, stated)
            .or_else(|| locate_blank_tolerant(&hunk.rows, &lines, cursor, stated))
            .or_else(|| locate_whitespace_tolerant(&hunk.rows, &lines, cursor, stated))?;
        let old_count = rows.iter().filter(|(k, _)| *k != b'+').count();
        let new_count = rows.iter().filter(|(k, _)| *k != b'-').count();
        if !ends_with_newline && at + old_count == lines.len() {
            return None;
        }
        // A hunk that removes everything it names (new count 0) is numbered
        // from the line before it, as unified diff and the exact applier expect.
        let new_start = at as isize + 1 + offset - isize::from(new_count == 0);
        out.push_str(&format!(
            "@@ -{},{} +{},{} @@\n",
            at + 1,
            old_count,
            new_start,
            new_count
        ));
        for (kind, value) in &rows {
            out.push(char::from(*kind));
            out.push_str(value);
            out.push('\n');
        }
        offset += new_count as isize - old_count as isize;
        cursor = at + old_count;
    }
    Some(out)
}

/// Where the hunk's old lines (context and removals) occur verbatim, nearest
/// to the stated start; the rows are kept as written.
fn locate_exact<'a>(
    rows: &[(u8, &'a str)],
    lines: &[&'a str],
    cursor: usize,
    stated: usize,
) -> Option<(usize, Vec<(u8, &'a str)>)> {
    let old: Vec<&str> = rows
        .iter()
        .filter(|(k, _)| *k != b'+')
        .map(|(_, v)| *v)
        .collect();
    let candidates: Vec<usize> = (cursor..=lines.len().saturating_sub(old.len()))
        .filter(|&at| at + old.len() <= lines.len())
        .filter(|&at| {
            old.iter()
                .enumerate()
                .all(|(i, value)| lines[at + i] == *value)
        })
        .collect();
    Some((closest(&candidates, stated)?, rows.to_vec()))
}

/// Last fallback: old lines that differ from the file only in leading or
/// trailing whitespace (lost indentation, trailing spaces). The match must be
/// unique nearest the stated start; the rebuilt rows use the file's own lines
/// so the repaired diff applies exactly.
fn locate_whitespace_tolerant<'a>(
    rows: &[(u8, &'a str)],
    lines: &[&'a str],
    cursor: usize,
    stated: usize,
) -> Option<(usize, Vec<(u8, &'a str)>)> {
    let old_count = rows.iter().filter(|(k, _)| *k != b'+').count();
    let starts: Vec<usize> = (cursor..lines.len())
        .filter(|&at| at + old_count <= lines.len())
        .filter(|&at| {
            rows.iter()
                .filter(|(k, _)| *k != b'+')
                .enumerate()
                .all(|(i, (_, value))| lines[at + i].trim() == value.trim())
        })
        .collect();
    let at = closest(&starts, stated)?;
    let mut next = at;
    let rebuilt = rows
        .iter()
        .map(|(kind, value)| {
            if *kind == b'+' {
                (*kind, *value)
            } else {
                next += 1;
                (*kind, lines[next - 1])
            }
        })
        .collect();
    Some((at, rebuilt))
}

/// Fallback for the other common model slip: context that drops or adds blank
/// lines (e.g. two blank lines before `</style>` written as none). Every
/// non-blank old line and every removed line must still match the file
/// exactly and in order; only blank *context* may differ. The rebuilt rows use
/// the file's own lines, so blank lines the model left out are kept (placed
/// before the next matched line) and extra blank context is dropped.
fn locate_blank_tolerant<'a>(
    rows: &[(u8, &'a str)],
    lines: &[&'a str],
    cursor: usize,
    stated: usize,
) -> Option<(usize, Vec<(u8, &'a str)>)> {
    let matches: Vec<(usize, Vec<(u8, &'a str)>)> = (cursor..lines.len())
        .filter_map(|at| align_blank_tolerant(rows, lines, at).map(|rebuilt| (at, rebuilt)))
        .collect();
    let starts: Vec<usize> = matches.iter().map(|(at, _)| *at).collect();
    let at = closest(&starts, stated)?;
    matches.into_iter().find(|(start, _)| *start == at)
}

/// Align `rows` with the file from line `at`, or `None` when they diverge.
fn align_blank_tolerant<'a>(
    rows: &[(u8, &'a str)],
    lines: &[&'a str],
    at: usize,
) -> Option<Vec<(u8, &'a str)>> {
    let blank = |value: &str| value.trim().is_empty();
    let mut out = Vec::with_capacity(rows.len() + 2);
    let mut next = at;
    for (kind, value) in rows {
        // The first old line must sit exactly at `at`, so each start is unique.
        let first = next == at;
        match *kind {
            b'+' => out.push((b'+', *value)),
            b' ' if blank(value) => {
                // Blank context the file has here is taken as written; one it lacks is dropped.
                if next < lines.len() && blank(lines[next]) {
                    out.push((b' ', lines[next]));
                    next += 1;
                } else if first {
                    return None;
                }
            }
            b'-' if blank(value) => {
                // Removing a blank line needs one exactly here.
                if next >= lines.len() || lines[next] != *value {
                    return None;
                }
                out.push((b'-', lines[next]));
                next += 1;
            }
            kind => {
                // The model left out blank lines before this one: keep them as context,
                // but never before the hunk's first line (that start would be ambiguous).
                while !first && next < lines.len() && blank(lines[next]) && lines[next] != *value {
                    out.push((b' ', lines[next]));
                    next += 1;
                }
                if next >= lines.len() || lines[next] != *value {
                    return None;
                }
                out.push((kind, lines[next]));
                next += 1;
            }
        }
    }
    (next > at).then_some(out)
}

/// Split the rows after the file headers into hunks; a bare empty row is a
/// blank context line (a common model formatting slip).
fn parse_hunks<'a>(rows: &[&'a str]) -> Option<Vec<Hunk<'a>>> {
    let mut hunks: Vec<Hunk<'a>> = Vec::new();
    for row in rows {
        if let Some(header) = row.strip_prefix("@@") {
            hunks.push(Hunk {
                stated_old_start: stated_old_start(header),
                rows: Vec::new(),
            });
            continue;
        }
        let hunk = hunks.last_mut()?;
        let entry = match row.as_bytes().first() {
            None => (b' ', ""),
            Some(kind @ (b' ' | b'-' | b'+')) => (*kind, &row[1..]),
            // No-newline markers and stray text need the exact applier.
            _ => return None,
        };
        hunk.rows.push(entry);
    }
    (!hunks.is_empty() && hunks.iter().all(|h| h.rows.iter().any(|(k, _)| *k != b' ')))
        .then_some(hunks)
}

/// The `-N` of a hunk header, 1 when it is missing or unreadable.
fn stated_old_start(header: &str) -> usize {
    header
        .trim_start()
        .strip_prefix('-')
        .and_then(|rest| rest.split([',', ' ']).next())
        .and_then(|n| n.parse().ok())
        .unwrap_or(1)
}

/// The candidate nearest to the stated start; a tie is ambiguous.
fn closest(candidates: &[usize], stated: usize) -> Option<usize> {
    let best = *candidates.iter().min_by_key(|&&at| at.abs_diff(stated))?;
    let distance = best.abs_diff(stated);
    (candidates
        .iter()
        .filter(|&&at| at.abs_diff(stated) == distance)
        .count()
        == 1)
        .then_some(best)
}
