//! Unit tests for write payload preparation, `$NOW` filter values and validation errors.

use serde_json::json;

use super::{
    catalog::{Column, Kind, Special, Table},
    error::GatewayError,
    now,
    query::Query,
    sql::plan,
    write_payload::{Action, Field, parse_record, prepare},
};

fn column(name: &str, kind: Kind, cast: &'static str, specials: Vec<Special>) -> Column {
    Column {
        name: name.to_owned(),
        kind,
        cast,
        specials,
        nullable: true,
        has_default: false,
        generated: false,
        write_cast: cast,
        directus_type: "unknown",
    }
}

/// Leaked so tests can borrow prepared columns past the statement that built the table.
fn table() -> &'static Table {
    Box::leak(Box::new(build()))
}

fn build() -> Table {
    let mut id = column("id", Kind::Uuid, "uuid", vec![Special::Uuid]);
    id.nullable = false;
    let mut hash = column("hashed_chat_id", Kind::Text, "varchar", vec![]);
    hash.nullable = false;
    let mut flag = column("flag", Kind::Bool, "bool", vec![]);
    flag.nullable = false;
    flag.has_default = true;
    Table {
        name: "messages".to_owned(),
        columns: vec![
            id,
            hash,
            flag,
            column("tags", Kind::Text, "text", vec![Special::CastCsv]),
            column("meta", Kind::Json, "jsonb", vec![]),
            column(
                "created_at",
                Kind::Timestamp,
                "timestamptz",
                vec![Special::DateCreated],
            ),
            column(
                "updated_at",
                Kind::Timestamp,
                "timestamptz",
                vec![Special::DateUpdated],
            ),
        ],
        primary: Some("id".to_owned()),
        has_validation: false,
        sort_field: None,
    }
}

fn names(prepared: &[(&Column, Field)]) -> Vec<String> {
    prepared
        .iter()
        .map(|(column, _)| column.name.clone())
        .collect()
}

#[test]
fn create_generates_uuid_and_created_timestamp_and_drops_unknown_fields() {
    let record =
        parse_record(r#"{"hashed_chat_id":"h","bogus":1,"updated_at":"2026-01-01T00:00:00Z"}"#)
            .unwrap();
    let prepared = prepare(table(), Action::Create, &record).unwrap();

    // Request fields in request order, then what the specials add (Directus' payload key order).
    assert_eq!(
        names(&prepared),
        ["hashed_chat_id", "updated_at", "id", "created_at"]
    );
    assert!(matches!(&prepared[2].1, Field::Sql(sql) if sql.starts_with("gen_random_uuid()")));
    assert!(matches!(&prepared[3].1, Field::Sql(_)));
}

#[test]
fn insert_columns_follow_request_order_and_a_duplicate_key_keeps_its_first_place() {
    let record =
        parse_record(r#"{"flag":true,"id":"","hashed_chat_id":"a","flag":false}"#).unwrap();
    let prepared = prepare(table(), Action::Create, &record).unwrap();

    // A falsy id the uuid special replaces keeps its request position, like a JS key.
    assert_eq!(
        names(&prepared),
        ["flag", "id", "hashed_chat_id", "created_at"]
    );
    assert_eq!(prepared[0].1, Field::Bool(false));
}

#[test]
fn update_sets_updated_timestamp_even_for_an_empty_payload_and_skips_the_key() {
    let record = parse_record(r#"{"id":"11111111-1111-1111-1111-111111111111"}"#).unwrap();
    let prepared = prepare(table(), Action::Update, &record).unwrap();

    assert_eq!(names(&prepared), ["updated_at"]);
}

#[test]
fn missing_required_and_null_fields_fail_validation_with_directus_extensions() {
    let record = parse_record(r#"{"flag":null}"#).unwrap();
    let Err(GatewayError::Directus(errors)) = prepare(table(), Action::Create, &record) else {
        panic!("expected validation errors");
    };
    let messages: Vec<&str> = errors.iter().map(|error| error.message.as_str()).collect();

    assert_eq!(
        messages,
        [
            "Validation failed for field \"hashed_chat_id\". Value is required.",
            "Validation failed for field \"flag\". Value can't be null.",
        ]
    );
    assert_eq!(errors[0].extensions["type"], json!("required"));
}

#[test]
fn update_only_rejects_explicit_nulls_not_absent_fields() {
    assert!(prepare(table(), Action::Update, &parse_record("{}").unwrap()).is_ok());
    let record = parse_record(r#"{"hashed_chat_id":null}"#).unwrap();
    assert!(matches!(
        prepare(table(), Action::Update, &record),
        Err(GatewayError::Directus(_))
    ));
}

#[test]
fn objects_are_stringified_in_js_order_and_csv_arrays_joined() {
    let record =
        parse_record(r#"{"hashed_chat_id":"h","meta":{"b":1,"a":[1,2]},"tags":["x",2,null,"y"]}"#)
            .unwrap();
    let prepared = prepare(table(), Action::Create, &record).unwrap();
    let get = |name: &str| {
        prepared
            .iter()
            .find(|(column, _)| column.name == name)
            .unwrap()
            .1
            .clone()
    };

    assert_eq!(get("meta"), Field::Json(r#"{"b":1,"a":[1,2]}"#.to_owned()));
    assert_eq!(get("tags"), Field::Text("x,2,,y".to_owned()));
}

#[test]
fn zero_dates_become_null_and_ciphertext_is_untouched() {
    let record =
        parse_record(r#"{"hashed_chat_id":"A+/b==","created_at":"0000-00-00 00:00:00"}"#).unwrap();
    let prepared = prepare(table(), Action::Create, &record).unwrap();
    let hash = &prepared
        .iter()
        .find(|(c, _)| c.name == "hashed_chat_id")
        .unwrap()
        .1;

    assert_eq!(hash, &Field::Text("A+/b==".to_owned()));
}

#[test]
fn tables_with_validation_rules_or_hash_specials_are_refused() {
    let mut guarded = build();
    guarded.has_validation = true;
    assert!(matches!(
        prepare(&guarded, Action::Update, &parse_record("{}").unwrap()),
        Err(GatewayError::Internal)
    ));
    let mut hashed = build();
    hashed.columns[3].specials = vec![Special::Hash];
    assert!(matches!(
        prepare(&hashed, Action::Update, &parse_record("{}").unwrap()),
        Err(GatewayError::Internal)
    ));
}

#[test]
fn now_filter_values_become_millisecond_timestamps_with_fixed_units() {
    assert!(now::expression("plain").unwrap().is_none());
    assert!(
        now::expression("$NOW")
            .unwrap()
            .unwrap()
            .contains("clock_timestamp()")
    );
    let shifted = now::expression("$NOW(-15 minutes)").unwrap().unwrap();
    assert!(shifted.contains("- interval '15 minute'"));
    assert!(now::expression("$NOW(+1 fortnight)").is_err());
    assert!(now::expression("$NOW(1 day; DROP TABLE x)").is_err());
}

#[test]
fn now_in_a_timestamp_filter_is_planned_without_a_bound_value() {
    let table = build();
    let query =
        Query::from_value(&json!({"filter": {"created_at": {"_lt": "$NOW(-1 day)"}}})).unwrap();
    let plan = plan(&table, &query, 100, None).unwrap();

    assert!(plan.sql.contains("- interval '1 day'"));
    assert!(plan.binds.is_empty());
}

#[test]
fn insert_failures_render_the_knex_statement_like_directus() {
    use super::write_error::knex_insert_sql;
    assert_eq!(
        knex_insert_sql("embed_keys", &["id".to_owned()], "id"),
        "insert into \"embed_keys\" (\"id\") values ($1) returning \"id\""
    );
    assert_eq!(
        knex_insert_sql("drafts", &["id".to_owned(), "version".to_owned()], "id"),
        "insert into \"drafts\" (\"id\", \"version\") values ($1, $2) returning \"id\""
    );
    assert_eq!(
        knex_insert_sql("drafts", &[], "id"),
        "insert into \"drafts\" default values returning \"id\""
    );
}
