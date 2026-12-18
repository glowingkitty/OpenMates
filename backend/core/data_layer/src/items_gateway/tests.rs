//! Unit tests for Directus-compatible value serialization, query parsing and SQL planning.

use serde_json::json;

use super::{
    catalog::{Column, Kind, Special, Table},
    error::GatewayError,
    query::{Query, parse_qs},
    serialize::{encode, js_number, reserialize_json},
    sql::plan,
};

fn table() -> Table {
    let column = |name: &str, kind, cast| Column {
        name: name.to_owned(),
        kind,
        cast,
        specials: Vec::new(),
        nullable: true,
        has_default: false,
        generated: false,
        write_cast: cast,
        directus_type: match cast {
            "uuid" => "uuid",
            "varchar" => "string",
            _ => "integer",
        },
    };
    Table {
        name: "embeds".to_owned(),
        columns: vec![
            column("id", Kind::Uuid, "uuid"),
            column("status", Kind::Text, "varchar"),
            column("created_at", Kind::Int, "int4"),
        ],
        primary: Some("id".to_owned()),
        has_validation: false,
        sort_field: None,
    }
}

#[test]
fn formats_numbers_like_javascript() {
    assert_eq!(js_number(5.0), "5");
    assert_eq!(js_number(0.1), "0.1");
    assert_eq!(js_number(1e21), "1e+21");
    assert_eq!(js_number(1e-7), "1e-7");
    assert_eq!(js_number(-0.0), "0");
    assert_eq!(js_number(f64::NAN), "null");
}

#[test]
fn reserializes_json_in_javascript_key_order() {
    assert_eq!(
        reserialize_json(r#"{"b": 1.0, "10": true, "2": null, "a": "x", "b": 2}"#).as_deref(),
        Some(r#"{"2":null,"10":true,"b":2,"a":"x"}"#)
    );
    assert!(reserialize_json("{broken").is_none());
}

#[test]
fn applies_special_handlers_on_read() {
    assert_eq!(
        encode(
            Kind::Text,
            &[Special::Hash, Special::Conceal],
            Some("secret".into())
        ),
        "\"**********\""
    );
    assert_eq!(encode(Kind::Text, &[Special::Conceal], None), "null");
    assert_eq!(
        encode(Kind::Int, &[Special::CastBoolean], Some("1".into())),
        "true"
    );
    assert_eq!(
        encode(Kind::Text, &[Special::CastJson], Some("{\"a\":1}".into())),
        "{\"a\":1}"
    );
    assert_eq!(
        encode(Kind::Text, &[Special::CastJson], Some("not json".into())),
        "\"not json\""
    );
    assert_eq!(
        encode(Kind::Text, &[Special::CastCsv], Some(String::new())),
        "[]"
    );
    assert_eq!(
        encode(Kind::Text, &[Special::CastCsv], Some("a,b".into())),
        "[\"a\",\"b\"]"
    );
    assert_eq!(encode(Kind::BigInt, &[], Some("12".into())), "\"12\"");
}

#[test]
fn parses_bracket_filters_and_lists() {
    let tree = parse_qs(
        "filter%5B_and%5D%5B0%5D%5Bstatus%5D%5B_eq%5D=a+b&fields%5B%5D=id&fields%5B%5D=status&_ts=1&limit=-1",
    );
    let query = Query::from_value(&tree).expect("query parses");
    assert_eq!(
        query.filter,
        Some(json!({"_and": [{"status": {"_eq": "a b"}}]}))
    );
    assert_eq!(
        query.fields,
        Some(vec!["id".to_owned(), "status".to_owned()])
    );
    assert_eq!(query.limit, Some(-1.0));
}

#[test]
fn plans_filters_with_bound_values_only() {
    let tree = parse_qs(
        "filter[status][_in]=a,b&filter[created_at][_gt]=5&sort=-created_at&limit=10&page=2",
    );
    let query = Query::from_value(&tree).expect("query parses");
    let planned = plan(&table(), &query, 100, None).expect("plan builds");
    assert!(planned.sql.contains("= ANY ($2::text[]::varchar[])"));
    assert!(planned.sql.contains("> $1::int4"));
    assert!(
        planned
            .sql
            .ends_with("ORDER BY \"embeds\".\"created_at\" DESC LIMIT 10 OFFSET 10")
    );
    assert!(!planned.sql.contains("a,b"));
}

#[test]
fn rejects_unknown_fields_and_operators() {
    let unknown_field = Query::from_value(&parse_qs("filter[nope][_eq]=1")).expect("parses");
    assert!(plan(&table(), &unknown_field, 100, None).is_err());
    let unknown_operator =
        Query::from_value(&parse_qs("filter[status][_bogus]=1")).expect("parses");
    assert!(plan(&table(), &unknown_operator, 100, None).is_err());
}

#[test]
fn empty_json_list_operators_are_invalid_queries_like_directus() {
    // Directus validate-query `validateList`: an empty array for a list
    // operator is a 400 INVALID_QUERY, never an empty or full match.
    for operator in ["_in", "_nin", "_between", "_nbetween"] {
        let query =
            Query::from_value(&json!({"filter": {"status": {operator: []}}})).expect("parses");
        match plan(&table(), &query, 100, None) {
            Err(GatewayError::InvalidQuery(reason)) => {
                assert_eq!(
                    reason,
                    format!("\"{operator}\" has to be an array of values")
                );
            }
            Err(other) => panic!("{operator}: expected InvalidQuery, got {other:?}"),
            Ok(_) => panic!("{operator}: empty list was accepted"),
        }
    }
}

#[test]
fn sorts_by_primary_key_when_no_sort_is_given() {
    let query = Query::from_value(&json!({})).expect("parses");
    let planned = plan(&table(), &query, 100, None).expect("plans");
    assert!(
        planned
            .sql
            .contains("ORDER BY \"embeds\".\"id\" ASC LIMIT 100")
    );
}

#[test]
fn sorts_by_collection_sort_field_before_primary_key() {
    let mut sorted = table();
    sorted.sort_field = Some("created_at".to_owned());
    let query = Query::from_value(&json!({})).expect("parses");
    let planned = plan(&sorted, &query, 100, None).expect("plans");
    assert!(
        planned
            .sql
            .contains("ORDER BY \"embeds\".\"created_at\" ASC")
    );
}

#[test]
fn sorts_grouped_reads_by_first_group_and_drops_sort_for_plain_aggregates() {
    let grouped = Query::from_value(&json!({"groupBy": ["status"], "aggregate": {"count": "*"}}))
        .expect("parses");
    let planned = plan(&table(), &grouped, 100, None).expect("plans");
    assert!(planned.sql.contains("ORDER BY \"embeds\".\"status\" ASC"));
    let plain =
        Query::from_value(&json!({"sort": "-id", "aggregate": {"count": "*"}})).expect("parses");
    let planned = plan(&table(), &plain, 100, None).expect("plans");
    assert!(!planned.sql.contains("ORDER BY"));
}

#[test]
fn users_wildcard_adds_policies_alias_sorted_by_access_sort() {
    let mut users = table();
    users.name = "directus_users".to_owned();
    for fields in [json!({}), json!({"fields": ["id", "policies"]})] {
        let query = Query::from_value(&fields).expect("parses");
        let planned = plan(&users, &query, 100, None).expect("plans");
        let last = planned.cols.last().expect("has columns");
        assert_eq!(last.key, "policies");
        assert!(planned.sql.contains(
            "json_agg(access.\"id\" ORDER BY access.\"sort\" ASC), '[]'::json)::text \
             FROM \"public\".\"directus_access\" AS access \
             WHERE access.\"user\" = \"directus_users\".\"id\")"
        ));
    }
    // Other collections have no such alias: the field stays unknown.
    let other = Query::from_value(&json!({"fields": ["policies"]})).expect("parses");
    assert!(plan(&table(), &other, 100, None).is_err());
}

#[test]
fn refuses_operators_the_directus_field_type_does_not_list() {
    // Directus 400 for the message cursor tie-break: `_lt` on uuid / varchar.
    for (field, kind) in [("id", "uuid"), ("status", "string")] {
        let query = Query::from_value(&json!({"filter": {"_or": [
            {"created_at": {"_lt": 5}},
            {field: {"_lt": "x"}},
        ]}}))
        .expect("parses");
        match plan(&table(), &query, 100, None) {
            Err(GatewayError::InvalidQuery(reason)) => assert_eq!(
                reason,
                format!("\"{kind}\" field type does not contain the \"_lt\" filter operator")
            ),
            Err(other) => panic!("{field}: expected InvalidQuery, got {other:?}"),
            Ok(_) => panic!("{field}: _lt was accepted"),
        }
    }
    // Ordered operators stay allowed on numbers.
    let numeric =
        Query::from_value(&json!({"filter": {"created_at": {"_lt": 5}}})).expect("parses");
    assert!(plan(&table(), &numeric, 100, None).is_ok());
}

#[test]
fn derives_directus_field_types_like_get_local_type() {
    use super::catalog::directus_type;
    assert_eq!(directus_type("character varying", ""), "string");
    assert_eq!(directus_type("text", ""), "text");
    assert_eq!(directus_type("bigint", ""), "bigInteger");
    assert_eq!(directus_type("timestamp with time zone", ""), "timestamp");
    assert_eq!(directus_type("timestamp without time zone", ""), "dateTime");
    assert_eq!(directus_type("text[]", ""), "unknown");
    assert_eq!(directus_type("text", "cast-json"), "json");
    assert_eq!(directus_type("character varying", "hash"), "hash");
    assert_eq!(directus_type("character varying", "uuid"), "uuid");
}

#[test]
fn unknown_fields_fail_like_directus_process_ast() {
    let expect = |query: serde_json::Value, reason: &str| {
        let query = Query::from_value(&query).expect("parses");
        match plan(&table(), &query, 100, None) {
            Err(GatewayError::ForbiddenReason(text)) => assert_eq!(text, reason),
            Err(other) => panic!("expected ForbiddenReason, got {other:?}"),
            Ok(_) => panic!("unknown field was accepted"),
        }
    };
    let one = "You don't have permission to access field \"nope\" in collection \"embeds\" or it does not exist. Queried in root.";
    expect(json!({"fields": ["id", "nope"]}), one);
    expect(json!({"filter": {"_or": [{"nope": {"_eq": 1}}]}}), one);
    expect(json!({"sort": ["-nope"]}), one);
    // Read-only paths (filter, sort) are checked before `fields`.
    expect(
        json!({"fields": ["other"], "filter": {"nope": 1}, "sort": ["gone"]}),
        "You don't have permission to access fields \"nope\", \"gone\" in collection \"embeds\" or they do not exist. Queried in root.",
    );
}

#[tokio::test]
async fn database_rejections_return_the_postgres_message_like_directus_admin_errors() {
    use axum::response::IntoResponse;

    let response =
        GatewayError::DatabaseRejected("embed_key_parent_unavailable".to_owned()).into_response();
    assert_eq!(
        response.status(),
        axum::http::StatusCode::INTERNAL_SERVER_ERROR
    );
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("an in-memory body is always readable");
    let body: serde_json::Value = serde_json::from_slice(&bytes).expect("the envelope is JSON");
    assert_eq!(
        body,
        json!({"errors": [{"message": "embed_key_parent_unavailable",
                           "extensions": {"code": "INTERNAL_SERVER_ERROR"}}]})
    );
}
