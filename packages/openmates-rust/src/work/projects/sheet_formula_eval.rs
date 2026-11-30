//! Spreadsheet formula engine for sheet embeds (shared core; the Apple shell
//! reaches it through UniFFI). Port of web `sheetFormulaEngine.ts`.
//! A table cell whose raw text starts with `=` is a formula. References use the
//! fullscreen grid coordinates: columns A, B, C... and rows count DATA rows (the
//! first row below the header is row 1). Evaluation is pure and recursive with
//! memoisation and cycle detection.
//! spec: specifications/features/embeds (sheet formulas).

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use super::sheet_formula_parse::{tokenize, Node, Parser};

const MAX_COLS: i64 = 702;
const MAX_ROWS: i64 = 10000;

/// Formula failure codes, shown verbatim in a cell like in a spreadsheet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FormulaError {
    /// `#DIV/0!`: division or modulo by zero, or AVERAGE of nothing.
    DivZero,
    /// `#REF!`: reference outside the supported grid.
    Ref,
    /// `#NAME?`: unknown function or bare name.
    Name,
    /// `#VALUE!`: a value cannot be used as a number.
    Value,
    /// `#CIRC!`: circular reference.
    Circ,
    /// `#ERROR!`: syntax error.
    Syntax,
    /// `#ERROR!` raised by a missing argument; unlike `Syntax`, IFERROR does
    /// not catch it (web throws a non-formula TypeError there).
    Internal,
}

impl FormulaError {
    /// The text shown in the cell.
    pub fn code(self) -> &'static str {
        match self {
            Self::DivZero => "#DIV/0!",
            Self::Ref => "#REF!",
            Self::Name => "#NAME?",
            Self::Value => "#VALUE!",
            Self::Circ => "#CIRC!",
            Self::Syntax | Self::Internal => "#ERROR!",
        }
    }
}

pub(super) type Res<T> = Result<T, FormulaError>;

/// A single cell value.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Scalar {
    Null,
    Num(f64),
    Str(String),
    Bool(bool),
}

/// A scalar or a rectangular range.
#[derive(Clone, Debug)]
pub(super) enum Value {
    S(Scalar),
    A(Vec<Vec<Scalar>>),
}

/// Result of [`evaluate_sheet`], same shape as web `EvaluatedSheet`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EvaluatedSheet {
    /// Display strings, same shape as the input grid (errors as `#...!` text).
    pub display: Vec<Vec<String>>,
    /// Whether the raw cell was a formula.
    pub is_formula: Vec<Vec<bool>>,
    /// The error code of a failed formula cell, else `None`.
    pub errors: Vec<Vec<Option<String>>>,
}

/// Whether raw cell text is a formula (`=` first, more than the `=`).
pub fn is_formula_text(raw: &str) -> bool {
    raw.trim_start().starts_with('=') && raw.trim().chars().count() > 1
}

fn is_js_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// Length in chars of the longest prefix matching `(\d+\.?\d*|\.\d+)(e[-+]?\d+)?`.
pub(super) fn number_prefix_len(s: &[char]) -> Option<usize> {
    let digits = |from: usize| {
        s[from.min(s.len())..]
            .iter()
            .take_while(|c| c.is_ascii_digit())
            .count()
    };
    let mut i = digits(0);
    if i > 0 {
        if s.get(i) == Some(&'.') {
            i += 1;
            i += digits(i);
        }
    } else if s.first() == Some(&'.') && digits(1) > 0 {
        i = 1 + digits(1);
    } else {
        return None;
    }
    if matches!(s.get(i), Some('e' | 'E')) {
        let mut j = i + 1;
        if matches!(s.get(j), Some('+' | '-')) {
            j += 1;
        }
        let d = digits(j);
        if d > 0 {
            i = j + d;
        }
    }
    Some(i)
}

fn is_currency(c: char) -> bool {
    matches!(c, '$' | '€' | '£' | '¥')
}

/// A literal cell text as a number when it looks numeric ("1,200", "$9.50", "12%").
pub fn parse_numeric_text(raw: &str) -> Option<f64> {
    let mut text = js_trim(raw).to_owned();
    if text.is_empty() {
        return None;
    }
    let mut percent = false;
    if text.ends_with('%') {
        percent = true;
        text = js_trim(&text[..text.len() - 1]).to_owned();
    }
    // /^([-+]?)\s*[$€£¥]\s*/ -> sign
    let chars: Vec<char> = text.chars().collect();
    let sign_len = usize::from(matches!(chars.first(), Some('-' | '+')));
    let mut k = sign_len;
    while chars.get(k).is_some_and(|c| is_js_space(*c)) {
        k += 1;
    }
    let mut chars = if chars.get(k).is_some_and(|c| is_currency(*c)) {
        k += 1;
        while chars.get(k).is_some_and(|c| is_js_space(*c)) {
            k += 1;
        }
        let mut out: Vec<char> = chars[..sign_len].to_vec();
        out.extend_from_slice(&chars[k..]);
        out
    } else {
        chars
    };
    // /\s*[$€£¥]$/
    if chars.last().is_some_and(|c| is_currency(*c)) {
        chars.pop();
        while chars.last().is_some_and(|c| is_js_space(*c)) {
            chars.pop();
        }
    }
    if is_grouped_number(&chars) {
        chars.retain(|c| *c != ',');
    }
    let body = if matches!(chars.first(), Some('-' | '+')) {
        &chars[1..]
    } else {
        &chars[..]
    };
    if number_prefix_len(body) != Some(body.len()) {
        return None;
    }
    let n: f64 = chars.iter().collect::<String>().parse().ok()?;
    if !n.is_finite() {
        return None;
    }
    Some(if percent { n / 100.0 } else { n })
}

/// `^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$`
fn is_grouped_number(c: &[char]) -> bool {
    let mut i = usize::from(matches!(c.first(), Some('-' | '+')));
    let lead = c[i.min(c.len())..]
        .iter()
        .take_while(|x| x.is_ascii_digit())
        .count();
    if !(1..=3).contains(&lead) {
        return false;
    }
    i += lead;
    let mut groups = 0;
    while c.get(i) == Some(&',') {
        if (1..=3).all(|d| c.get(i + d).is_some_and(|x| x.is_ascii_digit())) {
            i += 4;
            groups += 1;
        } else {
            return false;
        }
    }
    if groups == 0 {
        return false;
    }
    if c.get(i) == Some(&'.') {
        let d = c[i + 1..].iter().take_while(|x| x.is_ascii_digit()).count();
        if d == 0 {
            return false;
        }
        i += 1 + d;
    }
    i == c.len()
}

/// Letters (A, B, ..., AA) to a 0-based column index.
pub fn column_letters_to_index(letters: &str) -> i64 {
    letters
        .to_uppercase()
        .chars()
        .fold(0i64, |acc, ch| (acc * 26 + ch as i64 - 64).min(1 << 40))
        - 1
}

/// JS `String(number)`: shortest digits, exponent form from 1e21 / below 1e-6.
fn js_number_string(n: f64) -> String {
    if n == 0.0 {
        return "0".to_owned();
    }
    let sci = format!("{:e}", n.abs());
    let (mant, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let sign = if n < 0.0 { "-" } else { "" };
    let body = if k <= exp + 1 && exp < 21 {
        format!("{digits}{}", "0".repeat((exp + 1 - k) as usize))
    } else if 0 <= exp && exp < 21 {
        format!(
            "{}.{}",
            &digits[..(exp + 1) as usize],
            &digits[(exp + 1) as usize..]
        )
    } else if -6 <= exp && exp < 0 {
        format!("0.{}{digits}", "0".repeat((-exp - 1) as usize))
    } else {
        let e = if exp < 0 {
            format!("-{}", -exp)
        } else {
            format!("+{exp}")
        };
        if k == 1 {
            format!("{digits}e{e}")
        } else {
            format!("{}.{}e{e}", &digits[..1], &digits[1..])
        }
    };
    format!("{sign}{body}")
}

fn to_precision_12(n: f64) -> f64 {
    if !n.is_finite() {
        return n;
    }
    format!("{n:.11e}").parse().unwrap_or(n)
}

/// Cell number text, identical to web `formatNumber` (12 significant digits,
/// at most 4 decimals, no float noise).
pub fn format_number(n: f64) -> String {
    if !n.is_finite() {
        return "#VALUE!".to_owned();
    }
    let rounded = to_precision_12(n);
    if rounded.abs() >= 1e15 || (rounded != 0.0 && rounded.abs() < 1e-6) {
        return js_number_string(rounded);
    }
    let fixed: f64 = format!("{rounded:.4}").parse().unwrap_or(rounded);
    js_number_string(fixed)
}

pub(super) fn first(v: &Value) -> Scalar {
    match v {
        Value::S(s) => s.clone(),
        Value::A(a) => a
            .first()
            .and_then(|r| r.first())
            .cloned()
            .unwrap_or(Scalar::Null),
    }
}

pub(super) fn to_number(v: &Value) -> Res<f64> {
    match first(v) {
        Scalar::Null => Ok(0.0),
        Scalar::Num(n) => Ok(n),
        Scalar::Bool(b) => Ok(f64::from(u8::from(b))),
        Scalar::Str(s) if s.is_empty() => Ok(0.0),
        Scalar::Str(s) => parse_numeric_text(&s).ok_or(FormulaError::Value),
    }
}

pub(super) fn scalar_text(s: &Scalar) -> String {
    match s {
        Scalar::Null => String::new(),
        Scalar::Num(n) => format_number(*n),
        Scalar::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_owned(),
        Scalar::Str(s) => s.clone(),
    }
}

pub(super) fn to_text(v: &Value) -> String {
    scalar_text(&first(v))
}

pub(super) fn to_bool(v: &Value) -> Res<bool> {
    match first(v) {
        Scalar::Bool(b) => Ok(b),
        Scalar::Str(s) if s.eq_ignore_ascii_case("TRUE") => Ok(true),
        Scalar::Str(s) if s.eq_ignore_ascii_case("FALSE") => Ok(false),
        other => Ok(to_number(&Value::S(other))? != 0.0),
    }
}

pub(super) fn compare(op: &str, a: &Scalar, b: &Scalar) -> bool {
    let num = |s: &Scalar| match s {
        Scalar::Num(n) => Some(*n),
        Scalar::Bool(x) => Some(f64::from(u8::from(*x))),
        Scalar::Str(t) => parse_numeric_text(t),
        Scalar::Null => None,
    };
    let ord = if let (Some(l), Some(r)) = (num(a), num(b)) {
        l.partial_cmp(&r)
    } else {
        Some(
            scalar_text(a)
                .to_lowercase()
                .cmp(&scalar_text(b).to_lowercase()),
        )
    };
    use std::cmp::Ordering::*;
    match (op, ord) {
        ("=", o) => o == Some(Equal),
        ("<>", o) => o != Some(Equal),
        ("<", o) => o == Some(Less),
        (">", o) => o == Some(Greater),
        ("<=", o) => matches!(o, Some(Less | Equal)),
        (_, o) => matches!(o, Some(Greater | Equal)),
    }
}

/// Grid state while evaluating one sheet.
pub(super) struct Evaluator<'a> {
    pub(super) grid: &'a [Vec<String>],
    pub(super) row_count: usize,
    pub(super) col_count: usize,
    cache: HashMap<(usize, usize), Res<Scalar>>,
    active: HashSet<(usize, usize)>,
    asts: HashMap<String, Res<Rc<Node>>>,
}

impl<'a> Evaluator<'a> {
    fn parse_formula(&mut self, raw: &str) -> Res<Rc<Node>> {
        if let Some(hit) = self.asts.get(raw) {
            return hit.clone();
        }
        let body: String = js_trim(raw).chars().skip(1).collect();
        let parsed = tokenize(&body)
            .and_then(|t| Parser::new(t).parse())
            .map(Rc::new);
        self.asts.insert(raw.to_owned(), parsed.clone());
        parsed
    }

    pub(super) fn ref_to_coords(reference: &str) -> Res<(i64, i64)> {
        let letters: String = reference
            .chars()
            .take_while(|c| c.is_ascii_alphabetic())
            .collect();
        let digits = &reference[letters.len()..];
        if letters.is_empty() || digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
            return Err(FormulaError::Ref);
        }
        let row = digits.parse::<i64>().unwrap_or(i64::MAX) - 1;
        let col = column_letters_to_index(&letters);
        if row < 0 || col < 0 || row >= MAX_ROWS || col >= MAX_COLS {
            return Err(FormulaError::Ref);
        }
        Ok((row, col))
    }

    pub(super) fn cell_value(&mut self, row: usize, col: usize) -> Res<Scalar> {
        if row >= self.row_count || col >= self.col_count {
            return Ok(Scalar::Null);
        }
        if let Some(hit) = self.cache.get(&(row, col)) {
            return hit.clone();
        }
        let raw = self.grid[row].get(col).cloned().unwrap_or_default();
        if !is_formula_text(&raw) {
            let value = match parse_numeric_text(&raw) {
                Some(n) => Scalar::Num(n),
                None if raw.is_empty() => Scalar::Null,
                None => Scalar::Str(raw),
            };
            self.cache.insert((row, col), Ok(value.clone()));
            return Ok(value);
        }
        if !self.active.insert((row, col)) {
            return Err(FormulaError::Circ);
        }
        let result = self
            .parse_formula(&raw)
            .and_then(|ast| self.eval(&ast))
            .map(|v| first(&v))
            .map_err(|e| {
                if e == FormulaError::Internal {
                    FormulaError::Syntax
                } else {
                    e
                }
            });
        self.active.remove(&(row, col));
        self.cache.insert((row, col), result.clone());
        result
    }
}

/// Evaluate a grid of raw cell strings (data rows only; row 1 = first row).
/// Never fails: errors become Excel-style codes in `display`.
pub fn evaluate_sheet(raw_grid: &[Vec<String>]) -> EvaluatedSheet {
    let mut ev = Evaluator {
        grid: raw_grid,
        row_count: raw_grid.len(),
        col_count: raw_grid.iter().map(Vec::len).max().unwrap_or(0),
        cache: HashMap::new(),
        active: HashSet::new(),
        asts: HashMap::new(),
    };
    let mut out = EvaluatedSheet {
        display: vec![],
        is_formula: vec![],
        errors: vec![],
    };
    for (r, row) in raw_grid.iter().enumerate() {
        let (mut line, mut flags, mut errs) = (vec![], vec![], vec![]);
        for (c, raw) in row.iter().enumerate() {
            let formula = is_formula_text(raw);
            flags.push(formula);
            if !formula {
                line.push(raw.clone());
                errs.push(None);
                continue;
            }
            match ev.cell_value(r, c) {
                Ok(v) => {
                    line.push(scalar_text(&v));
                    errs.push(None);
                }
                Err(e) => {
                    line.push(e.code().to_owned());
                    errs.push(Some(e.code().to_owned()));
                }
            }
        }
        out.display.push(line);
        out.is_formula.push(flags);
        out.errors.push(errs);
    }
    out
}
