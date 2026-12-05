//! Tracing follows whether the started services include OpenObserve.
use super::collector_runs;

#[test]
fn tracing_is_on_only_when_openobserve_starts() {
    let names = |list: &[&str]| list.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
    assert!(collector_runs(&names(&["api", "openobserve", "promtail"])));
    assert!(!collector_runs(&names(&["api", "cms", "task-worker"])));
    assert!(!collector_runs(&[]));
}
