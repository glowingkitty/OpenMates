//! Covers flag reading, call execution and output of `apps electronics price-bom`.
use super::*;
use serde_json::json;

fn invocation(flags: &[(&str, Value)]) -> Invocation {
    Invocation {
        path: vec!["apps".into(), "electronics".into(), "price-bom".into()],
        positionals: vec![],
        flags: flags
            .iter()
            .map(|(k, v)| ((*k).into(), v.clone()))
            .collect(),
    }
}

fn response(requested: &str, stock: u64) -> Value {
    json!({"data": {"results": [{"id": "bom-1", "results": [{
        "requested_part_number": requested, "supplier_part_number": "C2040",
        "part_number": "RP2350B", "package": "QFN-80", "library_type": "extended",
        "stock": stock, "match": "exact",
        "price_breaks": [{"min_qty": 1, "max_qty": null, "unit_price_usd": 1.25}]}]}]}})
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[tokio::test]
async fn inline_parts_are_priced_into_a_table() {
    let i = invocation(&[("parts", json!("RP2350B:2")), ("boards", json!("3"))]);
    let sent = std::sync::Mutex::new(vec![]);
    let out = flow(&i, |call| {
        sent.lock().unwrap().push(call);
        async { Ok(response("RP2350B", 100)) }
    })
    .await
    .ok()
    .unwrap();
    assert_eq!(sent.lock().unwrap()[0]["requests"][0]["quantity"], 6);
    assert!(out.stdout.contains("RP2350B"));
    assert!(out.stdout.contains("Total (USD): 7.50"));
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[tokio::test]
async fn json_output_has_the_stable_keys() {
    let i = invocation(&[("parts", json!("RP2350B")), ("json", json!(true))]);
    let out = flow(&i, |_| async { Ok(response("RP2350B", 0)) })
        .await
        .ok()
        .unwrap();
    let value: Value = serde_json::from_str(&out.stdout).unwrap();
    assert_eq!(value["out_of_stock"], json!(["RP2350B"]));
    assert_eq!(value["currency"], "USD");
}

// contract-test: direct surface=cli assertions=electronics-component-search.cli-price-bom
#[test]
fn bad_input_is_refused_with_a_clear_message() {
    assert!(read_input(&invocation(&[])).is_err());
    assert!(read_input(&invocation(&[("parts", json!("A")), ("file", json!("x"))])).is_err());
    assert!(
        read_input(&invocation(&[
            ("parts", json!("A")),
            ("boards", json!("0"))
        ]))
        .is_err()
    );
    assert!(read_input(&invocation(&[("parts", json!("A")), ("query", json!("x"))])).is_err());
    assert!(supported(&invocation(&[])));
}
