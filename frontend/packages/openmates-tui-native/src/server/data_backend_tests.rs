//! The OPENMATES_DATA_BACKEND switch: off by default, exact value only, service mapping.
use super::data_backend::*;

#[test]
fn only_the_exact_value_rust_selects_the_rust_data_layer() {
    assert!(is_rust(Some("rust")));
    assert!(!is_rust(None));
    assert!(!is_rust(Some("directus")));
    assert!(!is_rust(Some("Rust")));
    assert!(!is_rust(Some("")));
}

#[test]
fn directus_mode_keeps_the_service_list_unchanged() {
    let list: Vec<String> = ["api", "cms", "cms-database", "cms-setup"].map(String::from).to_vec();
    assert_eq!(map_services(false, list.clone()), list);
}

#[test]
fn rust_mode_swaps_cms_for_data_layer_and_cms_setup_for_schema() {
    let list: Vec<String> = ["api", "cms", "cms-database", "cms-setup", "data-layer"].map(String::from).to_vec();
    assert_eq!(map_services(true, list), ["api", "data-layer", "cms-database", "schema"]);
    assert_eq!(setup_service(true), "schema");
    assert_eq!(setup_service(false), "cms-setup");
    assert_eq!(setup_image(true), "openmates-data-layer");
}

#[test]
fn setting_the_switch_replaces_an_existing_value() {
    let mut text = String::from("A=1\nOPENMATES_DATA_BACKEND=rust\n");
    set(&mut text, DIRECTUS);
    assert_eq!(text, "A=1\nOPENMATES_DATA_BACKEND=directus\n");
}
