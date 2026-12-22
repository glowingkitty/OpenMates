//! Switch planning for `server data-layer`: changed keys, list merge/removal, refusals, rollback text.
use super::data_layer_plan::{PlanError, catalog, is_active, plan_switch};
use std::collections::{BTreeMap, BTreeSet};

fn configured(area: &str) -> BTreeSet<String> {
    let cat = catalog().unwrap();
    cat.area(area)
        .unwrap()
        .workloads
        .iter()
        .flat_map(|w| [Some(w.url_env.clone()), w.token_env.clone()])
        .flatten()
        .collect()
}
fn applied() -> BTreeSet<String> {
    catalog().unwrap().migrations.into_iter().collect()
}
fn env_of(area: &str) -> BTreeMap<String, String> {
    catalog().unwrap().area(area).unwrap().routing.rust.clone()
}

#[test]
fn embedded_catalog_lists_areas_and_ordered_migrations() {
    let cat = catalog().unwrap();
    assert!(cat.areas.len() > 10);
    assert!(cat.migrations.windows(2).all(|w| w[0] < w[1]));
    assert_eq!(cat.migrations_path, "/migrations");
}

#[test]
fn switching_chat_to_rust_sets_exactly_its_routing_keys() {
    let cat = catalog().unwrap();
    let plan = plan_switch(&cat, "chat", "rust", &BTreeMap::new(), &configured("chat"), &applied()).unwrap();
    let chat = &cat.area("chat").unwrap().routing.rust;
    assert_eq!(plan.changes, *chat);
    assert_eq!(plan.rollback, "openmates server data-layer switch --area chat --to directus --yes");
}

#[test]
fn list_keys_merge_without_dropping_other_collections() {
    let cat = catalog().unwrap();
    let mut env = env_of("chat");
    env.insert("OPENMATES_DATA_ITEMS_COLLECTIONS".into(), "chats,custom_table".into());
    let plan = plan_switch(&cat, "chat", "rust", &env, &configured("chat"), &applied()).unwrap();
    let merged = &plan.changes["OPENMATES_DATA_ITEMS_COLLECTIONS"];
    assert!(merged.starts_with("chats,custom_table,messages"));
    assert!(!plan.changes.contains_key("OPENMATES_DATA_ITEMS_BACKEND"));
}

#[test]
fn already_applied_switch_changes_nothing() {
    let cat = catalog().unwrap();
    let env = env_of("chat");
    assert!(is_active(cat.area("chat").unwrap(), &env));
    let plan = plan_switch(&cat, "chat", "rust", &env, &configured("chat"), &applied()).unwrap();
    assert!(plan.changes.is_empty());
}

#[test]
fn rollback_removes_only_this_areas_collections() {
    let cat = catalog().unwrap();
    // voice stacks on chat: both are on rust.
    let mut env = env_of("chat");
    env.extend(env_of("voice"));
    let mut with_custom = env.clone();
    let list = with_custom["OPENMATES_DATA_ITEMS_COLLECTIONS"].clone();
    with_custom.insert("OPENMATES_DATA_ITEMS_COLLECTIONS".into(), format!("{list},custom_table"));
    // voice is active; chat is its base, so only voice can go first.
    let plan = plan_switch(&cat, "voice", "directus", &with_custom, &configured("voice"), &applied()).unwrap();
    let next = &plan.changes["OPENMATES_DATA_ITEMS_COLLECTIONS"];
    assert!(next.contains("custom_table") && next.contains("chats"));
    assert!(!next.contains("assistant_speech_manifests"));
    assert!(plan.rollback.ends_with("--area voice --to rust --yes"));
}

#[test]
fn refuses_rollback_of_base_with_active_dependents() {
    let cat = catalog().unwrap();
    let mut env = env_of("chat");
    env.extend(env_of("voice"));
    let err = plan_switch(&cat, "chat", "directus", &env, &configured("chat"), &applied()).unwrap_err();
    assert!(matches!(err, PlanError::HasActiveDependents(_, ref d) if d.contains(&"voice".to_owned())));
}

#[test]
fn refuses_unprovisioned_area() {
    let cat = catalog().unwrap();
    let err = plan_switch(&cat, "chat", "rust", &BTreeMap::new(), &BTreeSet::new(), &applied()).unwrap_err();
    assert_eq!(err, PlanError::NotProvisioned("chat".into()));
    assert!(err.to_string().contains("provision --area chat"));
}

#[test]
fn refuses_when_required_migrations_are_pending() {
    let cat = catalog().unwrap();
    let err = plan_switch(&cat, "chat", "rust", &BTreeMap::new(), &configured("chat"), &BTreeSet::new()).unwrap_err();
    assert!(matches!(err, PlanError::PendingMigrations(..)));
}

#[test]
fn migration_through_limits_required_migrations() {
    let cat = catalog().unwrap();
    let area = cat.area("storage-metering").unwrap();
    let needed = cat.required_migrations(area);
    assert_eq!(needed.last().copied(), area.migration_through.as_deref());
}

#[test]
fn refuses_area_whose_base_is_not_on_rust() {
    let cat = catalog().unwrap();
    let err = plan_switch(&cat, "voice", "rust", &BTreeMap::new(), &configured("voice"), &applied()).unwrap_err();
    assert_eq!(err, PlanError::RequiresBase("voice".into(), "chat".into()));
}

#[test]
fn refuses_unknown_area() {
    let cat = catalog().unwrap();
    let err = plan_switch(&cat, "nope", "rust", &BTreeMap::new(), &BTreeSet::new(), &applied()).unwrap_err();
    assert_eq!(err, PlanError::UnknownArea("nope".into()));
}
