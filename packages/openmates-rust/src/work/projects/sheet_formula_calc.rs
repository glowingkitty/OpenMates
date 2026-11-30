//! Expression evaluation and the function table of the sheet formula engine
//! (shared core). Mirrors `evalNode`, `FUNCTIONS` and helpers of web
//! `sheetFormulaEngine.ts`.
//! spec: specifications/features/embeds (sheet formulas).

use super::sheet_formula_eval::{
    compare, parse_numeric_text, scalar_text, to_bool, to_number, to_text, Evaluator, FormulaError,
    Res, Scalar, Value,
};
use super::sheet_formula_parse::Node;

fn sign(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() {
        x
    } else {
        x.signum()
    }
}

fn precise(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    format!("{x:.11e}").parse().unwrap_or(x)
}

fn round_to(value: f64, digits: f64, mode: u8) -> f64 {
    let f = 10f64.powf(digits.trunc());
    let x = value * f;
    let eps = x.abs() * 1e-12;
    let r = match mode {
        0 => sign(x) * (x.abs() + eps + 0.5).floor(),
        1 => sign(x) * (x.abs() - eps).ceil(),
        _ => sign(x) * (x.abs() + eps).floor(),
    };
    r / f
}

fn cells(v: &Value) -> Vec<&Scalar> {
    match v {
        Value::S(s) => vec![s],
        Value::A(a) => a.iter().flatten().collect(),
    }
}

/// Numbers in args: direct args are coerced, range cells count only if numeric.
fn collect_numbers(args: &[Value]) -> Res<Vec<f64>> {
    let mut out = Vec::new();
    for arg in args {
        match arg {
            Value::A(a) => {
                for cell in a.iter().flatten() {
                    match cell {
                        Scalar::Num(n) => out.push(*n),
                        Scalar::Str(s) => out.extend(parse_numeric_text(s)),
                        _ => {}
                    }
                }
            }
            other => out.push(to_number(other)?),
        }
    }
    Ok(out)
}

fn arg(args: &[Value], i: usize) -> Res<&Value> {
    args.get(i).ok_or(FormulaError::Internal)
}

fn num_arg(args: &[Value], i: usize) -> Res<f64> {
    to_number(arg(args, i)?)
}

fn opt_num(args: &[Value], i: usize, default: f64) -> Res<f64> {
    args.get(i).map_or(Ok(default), to_number)
}

fn num(n: f64) -> Res<Value> {
    Ok(Value::S(Scalar::Num(n)))
}

fn boolean(b: bool) -> Res<Value> {
    Ok(Value::S(Scalar::Bool(b)))
}

fn call_eager(name: &str, a: &[Value]) -> Res<Value> {
    match name {
        "SUM" => num(collect_numbers(a)?.iter().sum()),
        "PRODUCT" => num(collect_numbers(a)?.iter().product()),
        "AVERAGE" => {
            let n = collect_numbers(a)?;
            if n.is_empty() {
                return Err(FormulaError::DivZero);
            }
            num(n.iter().sum::<f64>() / n.len() as f64)
        }
        "MIN" => num(collect_numbers(a)?
            .into_iter()
            .reduce(f64::min)
            .unwrap_or(0.0)),
        "MAX" => num(collect_numbers(a)?
            .into_iter()
            .reduce(f64::max)
            .unwrap_or(0.0)),
        "COUNT" => num(a
            .iter()
            .flat_map(cells)
            .filter(|c| match c {
                Scalar::Num(_) => true,
                Scalar::Str(s) => parse_numeric_text(s).is_some(),
                _ => false,
            })
            .count() as f64),
        "COUNTA" => num(a
            .iter()
            .map(|x| match x {
                Value::A(r) => r
                    .iter()
                    .flatten()
                    .filter(|c| !matches!(c, Scalar::Null) && **c != Scalar::Str(String::new()))
                    .count(),
                Value::S(_) => 1,
            })
            .sum::<usize>() as f64),
        "ABS" => num(num_arg(a, 0)?.abs()),
        "SQRT" => {
            let n = num_arg(a, 0)?;
            if n < 0.0 {
                return Err(FormulaError::Value);
            }
            num(n.sqrt())
        }
        "POWER" => num(num_arg(a, 0)?.powf(num_arg(a, 1)?)),
        "MOD" => {
            let d = num_arg(a, 1)?;
            if d == 0.0 {
                return Err(FormulaError::DivZero);
            }
            let n = num_arg(a, 0)?;
            num(n - d * (n / d).floor())
        }
        "ROUND" => num(round_to(num_arg(a, 0)?, opt_num(a, 1, 0.0)?, 0)),
        "ROUNDUP" => num(round_to(num_arg(a, 0)?, opt_num(a, 1, 0.0)?, 1)),
        "ROUNDDOWN" => num(round_to(num_arg(a, 0)?, opt_num(a, 1, 0.0)?, 2)),
        "CEILING" | "FLOOR" => {
            let sig = opt_num(a, 1, 1.0)?;
            if sig == 0.0 {
                return num(0.0);
            }
            let q = precise(num_arg(a, 0)? / sig);
            num(if name == "CEILING" {
                q.ceil()
            } else {
                q.floor()
            } * sig)
        }
        "AND" => {
            for x in a {
                for c in cells(x) {
                    if !to_bool(&Value::S(c.clone()))? {
                        return boolean(false);
                    }
                }
            }
            boolean(true)
        }
        "OR" => {
            for x in a {
                for c in cells(x) {
                    if to_bool(&Value::S(c.clone()))? {
                        return boolean(true);
                    }
                }
            }
            boolean(false)
        }
        "NOT" => boolean(!to_bool(arg(a, 0)?)?),
        "TRUE" => boolean(true),
        "FALSE" => boolean(false),
        "CONCAT" => Ok(Value::S(Scalar::Str(
            a.iter()
                .map(|x| cells(x).into_iter().map(scalar_text).collect::<String>())
                .collect(),
        ))),
        "SUMPRODUCT" => {
            let arrays: Vec<Vec<&Scalar>> = a.iter().map(cells).collect();
            let len = arrays.first().map_or(0, Vec::len);
            if arrays.iter().any(|x| x.len() != len) {
                return Err(FormulaError::Value);
            }
            let mut sum = 0.0;
            for i in 0..len {
                let mut prod = 1.0;
                for arr in &arrays {
                    prod *= match arr[i] {
                        Scalar::Num(n) => *n,
                        Scalar::Str(s) => parse_numeric_text(s).unwrap_or(0.0),
                        _ => 0.0,
                    };
                }
                sum += prod;
            }
            num(sum)
        }
        _ => Err(FormulaError::Name),
    }
}

impl Evaluator<'_> {
    /// Evaluate one expression node.
    pub(super) fn eval(&mut self, node: &Node) -> Res<Value> {
        match node {
            Node::Num(v) => num(*v),
            Node::Str(v) => Ok(Value::S(Scalar::Str(v.clone()))),
            Node::Ref(r) => {
                let (row, col) = Self::ref_to_coords(r)?;
                Ok(Value::S(self.cell_value(row as usize, col as usize)?))
            }
            Node::Range(from, to) => {
                let a = Self::ref_to_coords(from)?;
                let b = Self::ref_to_coords(to)?;
                let last_row = a.0.max(b.0).min(self.row_count as i64 - 1);
                let last_col = a.1.max(b.1).min(self.col_count as i64 - 1);
                let mut out = Vec::new();
                for r in a.0.min(b.0)..=last_row {
                    let mut line = Vec::new();
                    for c in a.1.min(b.1)..=last_col {
                        line.push(self.cell_value(r as usize, c as usize)?);
                    }
                    out.push(line);
                }
                Ok(Value::A(out))
            }
            Node::Un(op, inner) => {
                let n = to_number(&self.eval(inner)?)?;
                num(if *op == '-' { -n } else { n })
            }
            Node::Pct(inner) => num(to_number(&self.eval(inner)?)? / 100.0),
            Node::Bin(op, a, b) => self.eval_binary(op, a, b),
            Node::Call(name, args) => self.eval_call(name, args),
        }
    }

    fn eval_binary(&mut self, op: &str, a: &Node, b: &Node) -> Res<Value> {
        if op == "&" {
            let left = to_text(&self.eval(a)?);
            return Ok(Value::S(Scalar::Str(left + &to_text(&self.eval(b)?))));
        }
        let l = self.eval(a)?;
        let r = self.eval(b)?;
        if matches!(op, "=" | "<>" | "<" | ">" | "<=" | ">=") {
            return boolean(compare(
                op,
                &super::sheet_formula_eval::first(&l),
                &super::sheet_formula_eval::first(&r),
            ));
        }
        let (x, y) = (to_number(&l)?, to_number(&r)?);
        match op {
            "+" => num(x + y),
            "-" => num(x - y),
            "*" => num(x * y),
            "/" if y == 0.0 => Err(FormulaError::DivZero),
            "/" => num(x / y),
            _ => {
                let p = x.powf(y);
                if p.is_finite() {
                    num(p)
                } else {
                    Err(FormulaError::Value)
                }
            }
        }
    }

    fn eval_call(&mut self, name: &str, args: &[Node]) -> Res<Value> {
        match name {
            "IF" => {
                if args.len() < 2 {
                    return Err(FormulaError::Syntax);
                }
                let cond = self.eval(&args[0])?;
                if to_bool(&cond)? {
                    self.eval(&args[1])
                } else if args.len() > 2 {
                    self.eval(&args[2])
                } else {
                    boolean(false)
                }
            }
            "IFERROR" => {
                if args.len() != 2 {
                    return Err(FormulaError::Syntax);
                }
                match self.eval(&args[0]) {
                    Err(FormulaError::Internal) => Err(FormulaError::Internal),
                    Err(_) => self.eval(&args[1]),
                    ok => ok,
                }
            }
            "SUM" | "PRODUCT" | "AVERAGE" | "MIN" | "MAX" | "COUNT" | "COUNTA" | "ABS" | "SQRT"
            | "POWER" | "MOD" | "ROUND" | "ROUNDUP" | "ROUNDDOWN" | "CEILING" | "FLOOR" | "AND"
            | "OR" | "NOT" | "TRUE" | "FALSE" | "CONCAT" | "SUMPRODUCT" => {
                let values = args.iter().map(|n| self.eval(n)).collect::<Res<Vec<_>>>()?;
                call_eager(name, &values)
            }
            _ => Err(FormulaError::Name),
        }
    }
}
