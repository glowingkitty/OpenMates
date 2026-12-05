//! Supporting tests for sending a prepared HTTPS request to a native executor.
use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

struct Recorder(AtomicUsize);

impl NativeHttpExecutor for Recorder {
    fn execute(
        &self,
        request: NativeHttpRequest,
    ) -> Pin<Box<dyn Future<Output = Result<NativeHttpResponse>> + Send + '_>> {
        Box::pin(async move {
            self.0.fetch_add(1, Ordering::SeqCst);
            assert_eq!(request.url.as_str(), "https://api.example.test/v1/native");
            assert_eq!(request.method, Method::POST);
            assert_eq!(request.timeout, Duration::from_secs(17));
            assert_eq!(request.headers["cookie"], "example=fixture");
            assert_eq!(&request.body.unwrap()[..], b"prepared");
            let mut headers = HeaderMap::new();
            headers.append("set-cookie", HeaderValue::from_static("alpha=one"));
            headers.append("set-cookie", HeaderValue::from_static("beta=two"));
            Ok(NativeHttpResponse {
                status: 409,
                headers,
                body: Zeroizing::new(b"original response".to_vec()),
            })
        })
    }
}

#[tokio::test]
async fn executor_receives_one_prepared_request_and_returns_duplicate_headers() {
    let url = url::Url::parse("https://api.example.test/v1/native").unwrap();
    let executor = Arc::new(Recorder(AtomicUsize::new(0)));
    let mut client = Client::new().unwrap();
    client.set_port(url.origin(), executor.clone());
    let mut response = client
        .post(url.clone())
        .header("Cookie", "example=fixture")
        .timeout(Duration::from_secs(17))
        .body("prepared")
        .send()
        .await
        .unwrap();
    assert_eq!(response.url(), &url);
    assert_eq!(response.status(), 409);
    assert_eq!(response.headers().get_all("set-cookie").iter().count(), 2);
    assert_eq!(
        &response.chunk().await.unwrap().unwrap()[..],
        b"original response"
    );
    assert!(response.chunk().await.unwrap().is_none());
    let error = client
        .post("https://other.example.test/v1/native")
        .send()
        .await;
    assert!(matches!(error, Err(Error::Forbidden)));
    assert_eq!(executor.0.load(Ordering::SeqCst), 1);
}

#[test]
fn session_reset_refuses_to_move_a_port_to_another_origin() {
    let api = "https://api.example.test";
    let mut client = crate::Client::new(api, None)
        .unwrap()
        .with_native_http_executor(Arc::new(Recorder(AtomicUsize::new(0))))
        .unwrap();
    assert_eq!(
        client.reset("https://other.example.test", None),
        Err(Error::Forbidden)
    );
    assert!(client.reset(api, None).is_ok());
}
