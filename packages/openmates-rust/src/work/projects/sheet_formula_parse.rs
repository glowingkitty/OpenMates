//! Tokenizer and parser of the sheet formula engine (shared core). Mirrors the
//! tokenizer, `Parser` and AST of web `sheetFormulaEngine.ts`.
//! spec: specifications/features/embeds (sheet formulas).

use super::sheet_formula_eval::{number_prefix_len, FormulaError, Res};

/// A lexical token of a formula body (without the leading `=`).
#[derive(Clone, Debug)]
pub(super) enum Token {
    Num(f64),
    Str(String),
    Ref(String),
    Name(String),
    Op(String),
}

/// Parsed formula expression.
#[derive(Clone, Debug)]
pub(super) enum Node {
    Num(f64),
    Str(String),
    Ref(String),
    Range(String, String),
    Un(char, Box<Node>),
    Pct(Box<Node>),
    Bin(String, Box<Node>, Box<Node>),
    Call(String, Vec<Node>),
}

/// Split a formula body into tokens; `#ERROR!` on anything unknown.
pub(super) fn tokenize(src: &str) -> Res<Vec<Token>> {
    let s: Vec<char> = src.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < s.len() {
        let ch = s[i];
        if ch.is_whitespace() || ch == '\u{feff}' {
            i += 1;
            continue;
        }
        if ch == '"' {
            let mut j = i + 1;
            let mut out = String::new();
            while j < s.len() {
                if s[j] == '"' {
                    if s.get(j + 1) == Some(&'"') {
                        out.push('"');
                        j += 2;
                        continue;
                    }
                    break;
                }
                out.push(s[j]);
                j += 1;
            }
            if j >= s.len() {
                return Err(FormulaError::Syntax);
            }
            tokens.push(Token::Str(out));
            i = j + 1;
            continue;
        }
        if let Some(len) = number_prefix_len(&s[i..]) {
            let text: String = s[i..i + len].iter().collect();
            tokens.push(Token::Num(text.parse().map_err(|_| FormulaError::Syntax)?));
            i += len;
            continue;
        }
        if let Some(len) = ref_len(&s[i..]) {
            let text: String = s[i..i + len].iter().filter(|c| **c != '$').collect();
            tokens.push(Token::Ref(text.to_uppercase()));
            i += len;
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let len = s[i..]
                .iter()
                .take_while(|c| c.is_ascii_alphanumeric() || **c == '_' || **c == '.')
                .count();
            let text: String = s[i..i + len].iter().collect();
            tokens.push(Token::Name(text.to_uppercase()));
            i += len;
            continue;
        }
        if i + 1 < s.len() {
            let two: String = s[i..i + 2].iter().collect();
            if matches!(two.as_str(), "<=" | ">=" | "<>") {
                tokens.push(Token::Op(two));
                i += 2;
                continue;
            }
        }
        if "+-*/^&%()<>=,:".contains(ch) {
            tokens.push(Token::Op(ch.to_string()));
            i += 1;
            continue;
        }
        return Err(FormulaError::Syntax);
    }
    Ok(tokens)
}

/// `^\$?[A-Za-z]{1,3}\$?\d+(?![A-Za-z0-9_(])` as a prefix length.
fn ref_len(s: &[char]) -> Option<usize> {
    let mut i = usize::from(s.first() == Some(&'$'));
    let letters = s[i.min(s.len())..]
        .iter()
        .take_while(|c| c.is_ascii_alphabetic())
        .count();
    if !(1..=3).contains(&letters) {
        return None;
    }
    i += letters;
    if s.get(i) == Some(&'$') {
        i += 1;
    }
    let digits = s[i.min(s.len())..]
        .iter()
        .take_while(|c| c.is_ascii_digit())
        .count();
    if digits == 0 {
        return None;
    }
    i += digits;
    match s.get(i) {
        Some(c) if c.is_ascii_alphanumeric() || *c == '_' || *c == '(' => None,
        _ => Some(i),
    }
}

/// Recursive-descent parser with the web precedence (comparison, `&`, `+-`, `*/`, `^`, unary, `%`).
pub(super) struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    pub(super) fn new(tokens: Vec<Token>) -> Self {
        Self { tokens, pos: 0 }
    }

    /// Parse the whole token list; `#ERROR!` on trailing tokens.
    pub(super) fn parse(mut self) -> Res<Node> {
        let node = self.comparison()?;
        if self.pos < self.tokens.len() {
            return Err(FormulaError::Syntax);
        }
        Ok(node)
    }

    fn peek_op(&self, ops: &[&str]) -> Option<String> {
        match self.tokens.get(self.pos) {
            Some(Token::Op(v)) if ops.contains(&v.as_str()) => Some(v.clone()),
            _ => None,
        }
    }

    fn binary(&mut self, ops: &[&str], next: fn(&mut Self) -> Res<Node>) -> Res<Node> {
        let mut left = next(self)?;
        while let Some(op) = self.peek_op(ops) {
            self.pos += 1;
            let right = next(self)?;
            left = Node::Bin(op, Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn comparison(&mut self) -> Res<Node> {
        self.binary(&["=", "<>", "<", ">", "<=", ">="], Self::concat)
    }
    fn concat(&mut self) -> Res<Node> {
        self.binary(&["&"], Self::additive)
    }
    fn additive(&mut self) -> Res<Node> {
        self.binary(&["+", "-"], Self::term)
    }
    fn term(&mut self) -> Res<Node> {
        self.binary(&["*", "/"], Self::power)
    }
    fn power(&mut self) -> Res<Node> {
        self.binary(&["^"], Self::unary)
    }

    fn unary(&mut self) -> Res<Node> {
        if let Some(op) = self.peek_op(&["-", "+"]) {
            self.pos += 1;
            let inner = self.unary()?;
            return Ok(Node::Un(op.chars().next().unwrap_or('+'), Box::new(inner)));
        }
        let mut node = self.primary()?;
        while self.peek_op(&["%"]).is_some() {
            self.pos += 1;
            node = Node::Pct(Box::new(node));
        }
        Ok(node)
    }

    fn primary(&mut self) -> Res<Node> {
        let tok = self
            .tokens
            .get(self.pos)
            .cloned()
            .ok_or(FormulaError::Syntax)?;
        self.pos += 1;
        match tok {
            Token::Num(v) => Ok(Node::Num(v)),
            Token::Str(v) => Ok(Node::Str(v)),
            Token::Ref(from) => {
                if self.peek_op(&[":"]).is_some() {
                    self.pos += 1;
                    let end = self.tokens.get(self.pos).cloned();
                    self.pos += 1;
                    return match end {
                        Some(Token::Ref(to)) => Ok(Node::Range(from, to)),
                        _ => Err(FormulaError::Syntax),
                    };
                }
                Ok(Node::Ref(from))
            }
            Token::Name(name) => {
                if self.peek_op(&["("]).is_none() {
                    if name == "TRUE" || name == "FALSE" {
                        return Ok(Node::Call(name, vec![]));
                    }
                    return Err(FormulaError::Name);
                }
                self.pos += 1;
                let mut args = Vec::new();
                if self.peek_op(&[")"]).is_none() {
                    args.push(self.comparison()?);
                    while self.peek_op(&[","]).is_some() {
                        self.pos += 1;
                        args.push(self.comparison()?);
                    }
                }
                if self.peek_op(&[")"]).is_none() {
                    return Err(FormulaError::Syntax);
                }
                self.pos += 1;
                Ok(Node::Call(name, args))
            }
            Token::Op(op) if op == "(" => {
                let inner = self.comparison()?;
                if self.peek_op(&[")"]).is_none() {
                    return Err(FormulaError::Syntax);
                }
                self.pos += 1;
                Ok(inner)
            }
            Token::Op(_) => Err(FormulaError::Syntax),
        }
    }
}
