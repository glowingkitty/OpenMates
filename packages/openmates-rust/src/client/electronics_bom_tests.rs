//! Covers BOM parsing, request planning, price-break selection and rendering.
use super::*;

fn item(req: &str, stock: u64, matched: &str) -> Value {
    json!({"requested_part_number": req, "supplier_part_number": "C1", "part_number": "MPN1",
        "package": "QFN", "library_type": "extended", "stock": stock, "match": matched,
        "price_breaks": [{"min_qty": 1, "max_qty": 9, "unit_price_usd": 1.0},
            {"min_qty": 10, "max_qty": null, "unit_price_usd": 0.5}]})
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[test]
fn csv_with_header_merges_duplicates_and_joins_designators() {
    let text = "Designator,MPN,Qty\n\"R1, R2\",RP2350B,2\nR3,rp2350b,1\n# note\n\nU1,CH446Q,\n";
    let parts = parse_bom(text).unwrap();
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0].qty_per_board, 3);
    assert_eq!(parts[0].designators, ["R1", "R2", "R3"]);
    assert_eq!(parts[1].qty_per_board, 1);
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[test]
fn plain_lines_and_inline_parts_default_to_one() {
    let parts = parse_bom("C2040 4\nRP2350B\n").unwrap();
    assert_eq!((parts[0].qty_per_board, parts[1].qty_per_board), (4, 1));
    let inline = parse_inline("RP2350B:1,C2040:4,CH446Q").unwrap();
    assert_eq!(
        inline.iter().map(|p| p.qty_per_board).collect::<Vec<_>>(),
        [1, 4, 1]
    );
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[test]
fn errors_name_the_line() {
    assert_eq!(
        parse_bom("C2040 x\n").unwrap_err(),
        BomError::Line(
            1,
            "quantity \"x\" must be a whole number of at least 1".into()
        )
    );
    assert!(matches!(
        parse_bom("Ref,Value\nR1,10k\n"),
        Err(BomError::Line(1, _))
    ));
    assert!(matches!(
        parse_bom("Part;Qty\n;2\n"),
        Err(BomError::Line(2, _))
    ));
    assert_eq!(parse_bom("# only\n").unwrap_err(), BomError::Empty);
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[test]
fn requests_group_by_quantity_and_chunk() {
    let parts: Vec<BomPart> = (0..130)
        .map(|i| BomPart {
            part: format!("P{i}"),
            qty_per_board: if i < 125 { 1 } else { 2 },
            designators: vec![],
        })
        .collect();
    let calls = build_skill_calls(&parts, 3, true).unwrap();
    assert_eq!(calls.len(), 1);
    let requests = calls[0]["requests"].as_array().unwrap();
    assert_eq!(requests.len(), 4);
    assert_eq!(requests[0]["part_numbers"].as_array().unwrap().len(), 60);
    assert_eq!(requests[0]["quantity"], 3);
    assert_eq!(requests[3]["quantity"], 6);
    assert_eq!(requests[0]["in_stock_only"], true);
    assert!(build_skill_calls(&parts, 0, false).is_err());
    let many: Vec<BomPart> = (0..11)
        .map(|i| BomPart {
            part: format!("P{i}"),
            qty_per_board: i + 1,
            designators: vec![],
        })
        .collect();
    assert_eq!(build_skill_calls(&many, 1, false).unwrap().len(), 2);
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[test]
fn prices_use_the_break_at_the_order_quantity() {
    let parts = parse_inline("A:5,B:1,C:1,D:1").unwrap();
    let grouped = json!({"data": {"results": [{"id": "bom-1", "results": [
        item("A", 100, "exact"), item("B", 0, "exact"), item("C", 0, "orderable_variant")]}]}});
    let report = price_bom(&parts, 2, &[grouped]).unwrap();
    let a = &report.lines[0];
    assert_eq!(
        (a.qty, a.unit_price, a.extended),
        (10, Some(0.5), Some(5.0))
    );
    assert_eq!(a.status, LineStatus::Ok);
    assert_eq!(report.lines[1].status, LineStatus::OutOfStock);
    assert_eq!(report.lines[2].status, LineStatus::OutOfStock);
    assert!(report.lines[2].variant);
    assert_eq!(report.lines[3].status, LineStatus::Missing);
    let json = report.to_json();
    assert_eq!(json["totals"]["missing"], 1);
    assert_eq!(json["missing"], json!(["D"]));
    assert_eq!(json["totals"]["extended_parts"], 3);
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[test]
fn flat_responses_flag_low_stock_variants_and_below_min_order() {
    let parts = parse_inline("a:1,B:1").unwrap();
    let mut low = item("A", 0, "exact");
    low["stock"] = json!(1);
    let mut cheap = item("b", 50, "packaging_variant");
    cheap["price_breaks"] = json!([{"min_qty": 5, "max_qty": null, "unit_price_usd": 2.0}]);
    let report = price_bom(&parts, 2, &[json!({"results": [low, cheap]})]).unwrap();
    assert_eq!(report.lines[0].status, LineStatus::InsufficientStock);
    assert_eq!(report.lines[1].status, LineStatus::Variant);
    assert!(report.lines[1].below_min_order);
    assert_eq!(report.lines[1].unit_price, Some(2.0));
    let text = report.to_text();
    assert!(text.contains("insufficient_stock"));
    assert!(text.contains("Total (USD): 6.00"));
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[test]
fn group_errors_are_reported_next_to_found_parts() {
    // Shape of the generic installed-provider delegate: one group per request id.
    let parts = parse_inline("A,B").unwrap();
    let response = json!({"results": [
        {"id": "bom-1", "results": [item("A", 50, "exact")], "providers": ["p"]},
        {"id": "bom-2", "results": [], "providers": [], "error": "provider timed out"}]});
    let report = price_bom(&parts, 1, &[response]).unwrap();
    assert_eq!(report.lines[1].status, LineStatus::Missing);
    assert_eq!(report.to_json()["errors"], json!(["provider timed out"]));
    assert!(
        report
            .to_text()
            .contains("Lookup error: provider timed out")
    );
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[test]
fn lookup_without_any_result_fails_with_the_skill_error() {
    let parts = parse_inline("A").unwrap();
    let response = json!({"results": [], "error": "No permitted provider is available for this capability.",
        "error_code": "provider_unavailable"});
    let error = price_bom(&parts, 1, &[response]).unwrap_err();
    assert!(matches!(error, BomError::Lookup(ref m) if m.contains("No permitted provider")));
}
