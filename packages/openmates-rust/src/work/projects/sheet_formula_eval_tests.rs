//! Sheet formula engine behaviour, ported from web `sheetFormulaEngine.test.ts`
//! plus extra cases for functions, number formatting and error codes.

use super::{evaluate_sheet, format_number, is_formula_text, parse_numeric_text};

fn grid(rows: &[&[&str]]) -> Vec<Vec<String>> {
    rows.iter()
        .map(|r| r.iter().map(|c| (*c).to_owned()).collect())
        .collect()
}

fn ev(rows: &[&[&str]]) -> Vec<Vec<String>> {
    evaluate_sheet(&grid(rows)).display
}

fn one(formula: &str) -> String {
    ev(&[&[formula]])[0][0].clone()
}

#[test]
fn evaluates_cell_refs_arithmetic_and_precedence() {
    assert_eq!(ev(&[&["2", "3", "=A1+B1*2"]])[0][2], "8");
    assert_eq!(ev(&[&["10"], &["=A1/4"]])[1][0], "2.5");
}

#[test]
fn supports_ranges_with_aggregate_functions() {
    let out = ev(&[
        &["1"],
        &["2"],
        &["x"],
        &["$3.50"],
        &["=SUM(A1:A4)"],
        &["=AVERAGE(A1:A2)"],
        &["=MAX(A1:A4)"],
        &["=COUNT(A1:A4)"],
    ]);
    let col: Vec<&str> = out.iter().skip(4).map(|r| r[0].as_str()).collect();
    assert_eq!(col, ["6.5", "1.5", "3.5", "3"]);
}

#[test]
fn supports_if_round_roundup_and_comparison() {
    let out = ev(&[
        &["7"],
        &[r#"=IF(A1>5,"high","low")"#],
        &["=ROUND(A1/3,2)"],
        &["=ROUNDUP(A1/3,0)"],
    ]);
    let col: Vec<&str> = out.iter().map(|r| r[0].as_str()).collect();
    assert_eq!(col, ["7", "high", "2.33", "3"]);
}

#[test]
fn recalculates_dependent_chains() {
    let make = |price: &'static str| {
        vec![
            vec!["Price", price],
            vec!["Cost", "4"],
            vec!["Profit", "=B1-B2"],
            vec!["Units", "=ROUNDUP(100/B3,0)"],
        ]
        .into_iter()
        .map(|r| r.into_iter().map(str::to_owned).collect())
        .collect::<Vec<Vec<String>>>()
    };
    assert_eq!(evaluate_sheet(&make("10")).display[3][1], "17");
    assert_eq!(evaluate_sheet(&make("14")).display[3][1], "10");
}

#[test]
fn reports_errors_instead_of_failing() {
    let out = ev(&[&[
        "0",
        "=1/A1",
        "=A1+",
        "=NOPE(1)",
        "=C1",
        "=SUM(",
        r#"=IFERROR(1/A1,"n/a")"#,
    ]]);
    assert_eq!(
        out[0][1..],
        ["#DIV/0!", "#ERROR!", "#NAME?", "#ERROR!", "#ERROR!", "n/a"]
    );
}

#[test]
fn detects_circular_references() {
    assert_eq!(ev(&[&["=B1", "=A1"]])[0], ["#CIRC!", "#CIRC!"]);
}

#[test]
fn parses_numeric_text_forms() {
    assert_eq!(parse_numeric_text("1,200.50"), Some(1200.5));
    assert_eq!(parse_numeric_text("€12"), Some(12.0));
    assert_eq!(parse_numeric_text("-$9.50"), Some(-9.5));
    assert_eq!(parse_numeric_text("9.50 $"), Some(9.5));
    assert_eq!(parse_numeric_text("25%"), Some(0.25));
    assert_eq!(parse_numeric_text("1e3"), Some(1000.0));
    assert_eq!(parse_numeric_text("1,20"), None);
    assert_eq!(parse_numeric_text("abc"), None);
    assert_eq!(parse_numeric_text(""), None);
}

#[test]
fn avoids_floating_point_noise() {
    assert_eq!(ev(&[&["0.1", "0.2", "=A1+B1"]])[0][2], "0.3");
}

#[test]
fn formats_numbers_like_the_web_engine() {
    assert_eq!(format_number(1.0 / 3.0), "0.3333");
    assert_eq!(format_number(-0.00001), "0");
    assert_eq!(format_number(2e15), "2000000000000000");
    assert_eq!(format_number(1e21), "1e+21");
    assert_eq!(format_number(1e-7), "1e-7");
    assert_eq!(format_number(f64::INFINITY), "#VALUE!");
    assert_eq!(format_number(-1234.5), "-1234.5");
}

#[test]
fn detects_formula_text() {
    assert!(is_formula_text("  =A1"));
    assert!(!is_formula_text("="));
    assert!(!is_formula_text("a=1"));
}

#[test]
fn evaluates_operators_and_functions() {
    assert_eq!(one("=2^3^2"), "64");
    assert_eq!(one("=-2^2"), "4");
    assert_eq!(one("=50%*4"), "2");
    assert_eq!(one(r#"="a"&1+1"#), "a2");
    assert_eq!(one("=ABS(-3)+SQRT(16)+POWER(2,3)"), "15");
    assert_eq!(one("=MOD(-7,3)"), "2");
    assert_eq!(one("=ROUNDDOWN(2.789,1)"), "2.7");
    assert_eq!(one("=ROUND(-2.5,0)"), "-3");
    assert_eq!(one("=CEILING(4.2,0.5)"), "4.5");
    assert_eq!(one("=FLOOR(4.7,2)"), "4");
    assert_eq!(one("=AND(1,TRUE,2>1)"), "TRUE");
    assert_eq!(one("=OR(0,FALSE)"), "FALSE");
    assert_eq!(one("=NOT(0)"), "TRUE");
    assert_eq!(one(r#"=CONCAT("a",1,TRUE)"#), "a1TRUE");
    assert_eq!(one("=PRODUCT(2,3,4)"), "24");
    assert_eq!(one("=IF(1>2,5)"), "FALSE");
    assert_eq!(one(r#"="B"="b""#), "TRUE");
    assert_eq!(one("=\"x\"<\"y\""), "TRUE");
}

#[test]
fn evaluates_sumproduct_counta_and_ranges() {
    let out = ev(&[
        &["1", "4"],
        &["2", "5"],
        &["", "x"],
        &["=SUMPRODUCT(A1:A2,B1:B2)", "=COUNTA(A1:B3)"],
        &["=SUM($A$1:B2)", "=SUMPRODUCT(A1:A2,B1:B3)"],
    ]);
    assert_eq!(out[3], ["14", "5"]);
    assert_eq!(out[4], ["12", "#VALUE!"]);
}

#[test]
fn reports_each_error_code() {
    assert_eq!(one("=SQRT(-1)"), "#VALUE!");
    assert_eq!(one(r#"="a"+1"#), "#VALUE!");
    assert_eq!(one("=MOD(1,0)"), "#DIV/0!");
    assert_eq!(one("=AVERAGE(Z9:Z9)"), "#DIV/0!");
    assert_eq!(one("=A0"), "#REF!");
    assert_eq!(one("=ZZZ1"), "#REF!");
    assert_eq!(one("=FOO"), "#NAME?");
    assert_eq!(one("=ABS()"), "#ERROR!");
    assert_eq!(one("=ABS()+IFERROR(ABS(),1)"), "#ERROR!");
    assert_eq!(one("=IF(1)"), "#ERROR!");
    assert_eq!(one("=\"open"), "#ERROR!");
    assert_eq!(one("=1 # 2"), "#ERROR!");
    assert_eq!(one("=0^-1"), "#VALUE!");
}

#[test]
fn flags_formulas_and_errors() {
    let out = evaluate_sheet(&grid(&[&["a", "=1/0", "=1+1", "="]]));
    assert_eq!(out.is_formula[0], [false, true, true, false]);
    assert_eq!(
        out.errors[0],
        [None, Some("#DIV/0!".to_owned()), None, None]
    );
    assert_eq!(out.display[0][3], "=");
}

#[test]
fn handles_ragged_rows_and_out_of_grid_refs() {
    let out = ev(&[&["5"], &["=A1+C9", "=B1"]]);
    assert_eq!(out[1], ["5", ""]);
}
