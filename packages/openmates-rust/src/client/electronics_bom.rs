//! Bill-of-materials pricing for `openmates apps electronics price-bom`.
//!
//! Shared core logic for every client shell: it parses a CSV/TSV/plain-text
//! BOM, merges duplicate parts, builds the batched `electronics.search_components`
//! requests (grouped by total quantity), prices every line from the returned
//! price breaks at the real order quantity and renders the report. It performs
//! no I/O; shells read the file and run the skill calls. The skill answers
//! grouped per request or flat; both shapes are accepted.
use serde_json::{Value, json};
use std::{collections::BTreeMap, fmt};

/// Most part numbers one skill request may carry.
pub const MAX_PARTS_PER_REQUEST: usize = 60;
/// Most requests one skill call may carry.
pub const MAX_REQUESTS_PER_CALL: usize = 10;

/// A refusal while reading or planning a BOM.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BomError {
    /// A line could not be read; carries its 1-based number.
    Line(usize, String),
    /// The BOM holds no parts.
    Empty,
    /// `--boards` is zero or the total quantity overflows.
    Boards(String),
    /// Every lookup failed: no part result came back and the skill reported
    /// errors (e.g. no provider installed, or the provider failed).
    Lookup(String),
}

impl fmt::Display for BomError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Line(n, m) => write!(f, "BOM line {n}: {m}"),
            Self::Empty => write!(f, "The BOM contains no parts."),
            Self::Boards(m) => write!(f, "{m}"),
            Self::Lookup(m) => write!(f, "Part lookup failed: {m}"),
        }
    }
}

impl std::error::Error for BomError {}

/// One merged BOM line: a part and how many are needed per board.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BomPart {
    /// Part number as first written (supplier or manufacturer number).
    pub part: String,
    /// Quantity per board, summed over duplicate rows.
    pub qty_per_board: u64,
    /// Reference designators of all merged rows.
    pub designators: Vec<String>,
}

/// Pricing status of one line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineStatus {
    /// Found, in stock for the full quantity.
    Ok,
    /// Found but stock is below the order quantity.
    InsufficientStock,
    /// Found but stock is zero.
    OutOfStock,
    /// No result for the requested part.
    Missing,
    /// Found only as a non-exact match; check the matched part.
    Variant,
}

impl LineStatus {
    /// Stable machine name used in JSON and the table.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::InsufficientStock => "insufficient_stock",
            Self::OutOfStock => "out_of_stock",
            Self::Missing => "missing",
            Self::Variant => "variant",
        }
    }
}

/// One priced BOM line.
#[derive(Debug, Clone)]
pub struct PricedLine {
    /// Requested part number.
    pub requested: String,
    /// Total quantity (per board x boards).
    pub qty: u64,
    /// Reference designators.
    pub designators: Vec<String>,
    /// Status of the line.
    pub status: LineStatus,
    /// True when the match is not exact.
    pub variant: bool,
    /// The matched result object, when found.
    pub matched: Option<Value>,
    /// Unit price at `qty`, when priced.
    pub unit_price: Option<f64>,
    /// `unit_price * qty`.
    pub extended: Option<f64>,
    /// Quantity is below the lowest price break or the minimum order.
    pub below_min_order: bool,
}

impl PricedLine {
    fn text(&self, key: &str) -> String {
        self.matched
            .as_ref()
            .and_then(|m| m[key].as_str())
            .unwrap_or("")
            .to_owned()
    }
}

/// The priced BOM.
#[derive(Debug, Clone)]
pub struct BomReport {
    /// Number of boards.
    pub boards: u64,
    /// Lines in BOM order.
    pub lines: Vec<PricedLine>,
    /// Lookup errors reported for some request groups; parts of those groups
    /// show as missing, so the errors are reported next to them.
    pub errors: Vec<String>,
}

fn split_row(line: &str, delimiter: char) -> Vec<String> {
    let (mut cells, mut cell, mut quoted) = (vec![], String::new(), false);
    for c in line.chars() {
        match c {
            '"' => quoted = !quoted,
            c if c == delimiter && !quoted => cells.push(std::mem::take(&mut cell)),
            c => cell.push(c),
        }
    }
    cells.push(cell);
    cells.into_iter().map(|c| c.trim().to_owned()).collect()
}

fn parse_qty(raw: &str, line: usize) -> Result<u64, BomError> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(1);
    }
    let value = raw.parse::<u64>().ok().or_else(|| {
        raw.parse::<f64>()
            .ok()
            .filter(|v| v.fract() == 0.0 && *v >= 0.0)
            .map(|v| v as u64)
    });
    match value {
        Some(q) if q >= 1 => Ok(q),
        _ => Err(BomError::Line(
            line,
            format!("quantity \"{raw}\" must be a whole number of at least 1"),
        )),
    }
}

struct Columns {
    part: usize,
    qty: Option<usize>,
    reference: Option<usize>,
}

fn header_columns(cells: &[String]) -> Option<Columns> {
    let lower: Vec<String> = cells.iter().map(|c| c.to_lowercase()).collect();
    let qty = lower.iter().position(|h| {
        ["qty", "quantity", "count", "per board"]
            .iter()
            .any(|k| h.contains(k))
    });
    let reference = lower.iter().position(|h| {
        ["designator", "reference", "refdes"]
            .iter()
            .any(|k| h.contains(k))
            || h == "ref"
    });
    let mut best: Option<(usize, u8)> = None;
    for (i, h) in lower.iter().enumerate() {
        if Some(i) == qty || Some(i) == reference {
            continue;
        }
        let tokens: Vec<&str> = h.split(|c: char| !c.is_alphanumeric()).collect();
        let matches = h.contains("part") || h.contains("mpn") || tokens.contains(&"pn");
        if !matches {
            continue;
        }
        let score = if h.contains("mpn") || h.contains("supplier") || h.contains("manufacturer") {
            2
        } else {
            1
        };
        if best.is_none_or(|(_, s)| score > s) {
            best = Some((i, score));
        }
    }
    best.map(|(part, _)| Columns {
        part,
        qty,
        reference,
    })
}

fn add(out: &mut Vec<BomPart>, part: &str, qty: u64, designators: &[String]) {
    let key = part.to_lowercase();
    if let Some(existing) = out.iter_mut().find(|p| p.part.to_lowercase() == key) {
        existing.qty_per_board += qty;
        existing.designators.extend_from_slice(designators);
    } else {
        out.push(BomPart {
            part: part.to_owned(),
            qty_per_board: qty,
            designators: designators.to_vec(),
        });
    }
}

/// Parse a CSV, TSV or plain-text BOM and merge duplicate parts.
///
/// A delimited file needs a header row naming a part column (any header
/// containing "part", "mpn" or "pn"); quantity (`qty`, `quantity`, `count`,
/// `per board`) and designator columns are optional. Without a delimiter each
/// line is `PART [QTY]`. Blank lines and lines starting with `#` or `//` are
/// skipped.
///
/// # Errors
/// [`BomError::Line`] with the line number for a bad quantity, a missing part
/// or a missing part column; [`BomError::Empty`] when no part remains.
pub fn parse_bom(text: &str) -> Result<Vec<BomPart>, BomError> {
    let rows: Vec<(usize, &str)> = text
        .lines()
        .enumerate()
        .map(|(i, l)| (i + 1, l.trim().trim_start_matches('\u{feff}')))
        .filter(|(_, l)| !l.is_empty() && !l.starts_with('#') && !l.starts_with("//"))
        .collect();
    let mut out = vec![];
    let Some(&(first_no, first)) = rows.first() else {
        return Err(BomError::Empty);
    };
    let delimiter = ['\t', ';', ','].into_iter().find(|d| first.contains(*d));
    if let Some(d) = delimiter {
        let header = split_row(first, d);
        let columns = header_columns(&header).ok_or_else(|| {
            BomError::Line(first_no, "no part column found; the header needs a column such as \"Part Number\" or \"MPN\"".into())
        })?;
        for &(no, line) in &rows[1..] {
            let cells = split_row(line, d);
            let part = cells.get(columns.part).map(String::as_str).unwrap_or("");
            if part.is_empty() {
                return Err(BomError::Line(no, "the part column is empty".into()));
            }
            let qty = parse_qty(
                columns
                    .qty
                    .and_then(|i| cells.get(i))
                    .map(String::as_str)
                    .unwrap_or(""),
                no,
            )?;
            let refs: Vec<String> = columns
                .reference
                .and_then(|i| cells.get(i))
                .map(|r| {
                    r.split([',', ' ', ';'])
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            add(&mut out, part, qty, &refs);
        }
    } else {
        for &(no, line) in &rows {
            let tokens: Vec<&str> = line.split_whitespace().collect();
            let (part, qty) = match tokens.as_slice() {
                [part] => (*part, 1),
                [part, qty] => (*part, parse_qty(qty, no)?),
                _ => return Err(BomError::Line(no, "expected \"PART [QTY]\"".into())),
            };
            add(&mut out, part, qty, &[]);
        }
    }
    if out.is_empty() {
        Err(BomError::Empty)
    } else {
        Ok(out)
    }
}

/// Parse `--parts "RP2350B:1,C2040:4,CH446Q"` (quantity per board defaults to 1).
///
/// # Errors
/// [`BomError::Line`] (entry number) for a bad quantity or empty part;
/// [`BomError::Empty`] when no part is given.
pub fn parse_inline(parts: &str) -> Result<Vec<BomPart>, BomError> {
    let mut out = vec![];
    for (i, entry) in parts
        .split([',', '\n'])
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .enumerate()
    {
        let (part, qty) = match entry.rsplit_once(':') {
            Some((p, q)) => (p.trim(), parse_qty(q, i + 1)?),
            None => (entry, 1),
        };
        if part.is_empty() {
            return Err(BomError::Line(i + 1, "the part number is empty".into()));
        }
        add(&mut out, part, qty, &[]);
    }
    if out.is_empty() {
        Err(BomError::Empty)
    } else {
        Ok(out)
    }
}

/// Total order quantity of `part`.
fn total_qty(part: &BomPart, boards: u64) -> Result<u64, BomError> {
    if boards == 0 {
        return Err(BomError::Boards("--boards must be at least 1.".into()));
    }
    part.qty_per_board
        .checked_mul(boards)
        .filter(|q| *q <= 10_000_000)
        .ok_or_else(|| {
            BomError::Boards(format!(
                "Order quantity of {} exceeds 10,000,000.",
                part.part
            ))
        })
}

/// Build the `search_components` skill inputs: parts are grouped by total
/// quantity (the skill takes one quantity per request), chunked to
/// [`MAX_PARTS_PER_REQUEST`] parts and [`MAX_REQUESTS_PER_CALL`] requests per
/// call. Run every returned input and pass all responses to [`price_bom`].
///
/// # Errors
/// [`BomError::Boards`] for zero boards or a quantity above the skill limit.
pub fn build_skill_calls(
    parts: &[BomPart],
    boards: u64,
    in_stock_only: bool,
) -> Result<Vec<Value>, BomError> {
    let mut groups: BTreeMap<u64, Vec<&str>> = BTreeMap::new();
    for part in parts {
        groups
            .entry(total_qty(part, boards)?)
            .or_default()
            .push(&part.part);
    }
    let mut requests = vec![];
    for (qty, names) in groups {
        for chunk in names.chunks(MAX_PARTS_PER_REQUEST) {
            requests.push(json!({
                "id": format!("bom-{}", requests.len() + 1),
                "part_numbers": chunk,
                "quantity": qty,
                "max_results": 1,
                "in_stock_only": in_stock_only,
            }));
        }
    }
    Ok(requests
        .chunks(MAX_REQUESTS_PER_CALL)
        .map(|c| json!({"requests": c}))
        .collect())
}

/// Collect result objects and error strings from one skill response, whether
/// grouped per request (`results[].results[]`) or flat (`results[]`), with or
/// without a `data` wrapper.
fn collect(response: &Value, items: &mut Vec<Value>, errors: &mut Vec<String>) {
    let data = if response["data"].is_object() {
        &response["data"]
    } else {
        response
    };
    if let Some(e) = data["error"].as_str().filter(|e| !e.is_empty()) {
        errors.push(e.to_owned());
    }
    for entry in data["results"].as_array().into_iter().flatten() {
        if let Some(inner) = entry["results"].as_array() {
            items.extend(inner.iter().cloned());
            if let Some(e) = entry["error"].as_str().filter(|e| !e.is_empty()) {
                errors.push(e.to_owned());
            }
        } else if entry["requested_part_number"].is_string() {
            items.push(entry.clone());
        }
    }
}

/// Unit price at `qty` from `price_breaks`; the flag is true below the lowest break.
fn unit_price(item: &Value, qty: u64) -> Option<(f64, bool)> {
    let mut breaks: Vec<(u64, f64)> = item["price_breaks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|b| Some((b["min_qty"].as_u64()?, b["unit_price_usd"].as_f64()?)))
        .collect();
    breaks.sort_by_key(|b| b.0);
    let Some(lowest) = breaks.first().copied() else {
        return item["unit_price_usd"].as_f64().map(|p| (p, false));
    };
    Some(
        breaks
            .iter()
            .rev()
            .find(|b| b.0 <= qty)
            .map_or((lowest.1, true), |b| (b.1, false)),
    )
}

/// Price every part from the skill `responses` (one per call from
/// [`build_skill_calls`]). Unit prices are recomputed at the order quantity.
///
/// # Errors
/// [`BomError::Boards`] as in [`build_skill_calls`]; [`BomError::Lookup`] when
/// no result came back and the skill reported errors.
pub fn price_bom(
    parts: &[BomPart],
    boards: u64,
    responses: &[Value],
) -> Result<BomReport, BomError> {
    let (mut items, mut errors) = (vec![], vec![]);
    for response in responses {
        collect(response, &mut items, &mut errors);
    }
    errors.dedup();
    if items.is_empty() && !errors.is_empty() {
        return Err(BomError::Lookup(errors.join(" ")));
    }
    let mut lines = vec![];
    for part in parts {
        let qty = total_qty(part, boards)?;
        let key = part.part.to_lowercase();
        let mut matching = items
            .iter()
            .filter(|i| {
                i["requested_part_number"]
                    .as_str()
                    .is_some_and(|r| r.to_lowercase() == key)
            })
            .peekable();
        let first = matching.peek().copied();
        let best = matching.find(|i| i["match"] == "exact").or(first);
        let mut line = PricedLine {
            requested: part.part.clone(),
            qty,
            designators: part.designators.clone(),
            status: LineStatus::Missing,
            variant: false,
            matched: best.cloned(),
            unit_price: None,
            extended: None,
            below_min_order: false,
        };
        if let Some(item) = best {
            let stock = item["stock"].as_u64().unwrap_or(0);
            line.variant = item["match"].as_str().is_some_and(|m| m != "exact");
            if let Some((unit, below)) = unit_price(item, qty) {
                line.unit_price = Some(unit);
                line.extended = Some(unit * qty as f64);
                line.below_min_order =
                    below || item["min_order_qty"].as_u64().is_some_and(|m| qty < m);
            }
            line.status = if stock == 0 {
                LineStatus::OutOfStock
            } else if stock < qty {
                LineStatus::InsufficientStock
            } else if line.variant {
                LineStatus::Variant
            } else {
                LineStatus::Ok
            };
        }
        lines.push(line);
    }
    Ok(BomReport {
        boards,
        lines,
        errors,
    })
}

impl BomReport {
    fn count(&self, status: LineStatus) -> usize {
        self.lines.iter().filter(|l| l.status == status).count()
    }

    fn library(&self, kind: &str) -> usize {
        self.lines
            .iter()
            .filter(|l| l.text("library_type") == kind)
            .count()
    }

    fn total(&self) -> f64 {
        self.lines.iter().filter_map(|l| l.extended).sum()
    }

    /// Stable JSON: `{boards, currency, lines, totals, missing, out_of_stock}`.
    pub fn to_json(&self) -> Value {
        let lines: Vec<Value> = self
            .lines
            .iter()
            .map(|l| {
                json!({
                    "requested_part_number": l.requested,
                    "designators": l.designators,
                    "quantity": l.qty,
                    "status": l.status.as_str(),
                    "variant": l.variant,
                    "below_min_order": l.below_min_order,
                    "supplier_part_number": l.text("supplier_part_number"),
                    "part_number": l.text("part_number"),
                    "manufacturer": l.text("manufacturer"),
                    "package": l.text("package"),
                    "description": l.text("description"),
                    "library_type": l.text("library_type"),
                    "stock": l.matched.as_ref().and_then(|m| m["stock"].as_u64()),
                    "unit_price_usd": l.unit_price,
                    "extended_price_usd": l.extended,
                    "datasheet_url": l.text("datasheet_url"),
                    "product_url": l.text("product_url"),
                    "match": l.text("match"),
                })
            })
            .collect();
        let names = |status: LineStatus| -> Vec<&str> {
            self.lines
                .iter()
                .filter(|l| l.status == status)
                .map(|l| l.requested.as_str())
                .collect()
        };
        let total = self.total();
        json!({
            "boards": self.boards,
            "currency": "USD",
            "lines": lines,
            "totals": {
                "boards": self.boards,
                "lines": self.lines.len(),
                "found": self.lines.len() - self.count(LineStatus::Missing),
                "missing": self.count(LineStatus::Missing),
                "out_of_stock": self.count(LineStatus::OutOfStock),
                "insufficient_stock": self.count(LineStatus::InsufficientStock),
                "variants": self.lines.iter().filter(|l| l.variant).count(),
                "basic_parts": self.library("basic"),
                "preferred_parts": self.library("preferred"),
                "extended_parts": self.library("extended"),
                "total_usd": total,
                "per_board_usd": total / self.boards.max(1) as f64,
            },
            "missing": names(LineStatus::Missing),
            "out_of_stock": names(LineStatus::OutOfStock),
            "errors": self.errors,
        })
    }

    /// Aligned table, totals and the list of parts needing attention.
    pub fn to_text(&self) -> String {
        let header = [
            "Requested",
            "Matched",
            "MPN",
            "Package",
            "Type",
            "Stock",
            "Qty",
            "Unit",
            "Extended",
            "Status",
        ];
        let mut rows: Vec<Vec<String>> = vec![header.iter().map(|h| (*h).to_owned()).collect()];
        for l in &self.lines {
            let mut status = l.status.as_str().to_owned();
            if l.variant && l.status != LineStatus::Variant {
                status.push_str(" (variant)");
            }
            if l.below_min_order {
                status.push_str(" (below min order)");
            }
            rows.push(vec![
                l.requested.clone(),
                l.text("supplier_part_number"),
                l.text("part_number"),
                l.text("package"),
                l.text("library_type"),
                l.matched
                    .as_ref()
                    .and_then(|m| m["stock"].as_u64())
                    .map_or(String::new(), |s| s.to_string()),
                l.qty.to_string(),
                l.unit_price.map_or(String::new(), |p| format!("{p:.4}")),
                l.extended.map_or(String::new(), |p| format!("{p:.2}")),
                status,
            ]);
        }
        let widths: Vec<usize> = (0..header.len())
            .map(|c| rows.iter().map(|r| r[c].chars().count()).max().unwrap_or(0))
            .collect();
        let right = [5, 6, 7, 8];
        let mut out = String::new();
        for row in &rows {
            let cells: Vec<String> = row
                .iter()
                .enumerate()
                .map(|(c, v)| {
                    let pad = widths[c] - v.chars().count();
                    if right.contains(&c) {
                        format!("{}{v}", " ".repeat(pad))
                    } else {
                        format!("{v}{}", " ".repeat(pad))
                    }
                })
                .collect();
            out.push_str(cells.join("  ").trim_end());
            out.push('\n');
        }
        let t = &self.to_json()["totals"];
        out.push_str(&format!(
            "\nBoards: {}  Lines: {}  Found: {}  Missing: {}  Out of stock: {}  Insufficient stock: {}\n",
            self.boards, t["lines"], t["found"], t["missing"], t["out_of_stock"], t["insufficient_stock"]
        ));
        out.push_str(&format!(
            "Basic: {}  Preferred: {}  Extended: {}\n",
            t["basic_parts"], t["preferred_parts"], t["extended_parts"]
        ));
        out.push_str(&format!(
            "Total (USD): {:.2}  Per board: {:.2}\n",
            self.total(),
            self.total() / self.boards.max(1) as f64
        ));
        for (title, status) in [
            ("Missing", LineStatus::Missing),
            ("Out of stock", LineStatus::OutOfStock),
        ] {
            let names: Vec<&str> = self
                .lines
                .iter()
                .filter(|l| l.status == status)
                .map(|l| l.requested.as_str())
                .collect();
            if !names.is_empty() {
                out.push_str(&format!("{title}: {}\n", names.join(", ")));
            }
        }
        for error in &self.errors {
            out.push_str(&format!("Lookup error: {error}\n"));
        }
        out
    }
}

#[cfg(test)]
#[path = "electronics_bom_tests.rs"]
mod tests;
