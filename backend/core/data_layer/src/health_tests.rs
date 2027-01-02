use axum::{extract::State, http::StatusCode};

#[tokio::test]
async fn reports_unavailable_without_a_database_pool() {
    let (status, _body) = super::check(State(None)).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}
