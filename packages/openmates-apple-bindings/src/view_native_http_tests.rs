//! Supporting tests for the reply/cancellation handoff of the Apple HTTPS port.
use super::*;
use std::time::Duration;

#[derive(Default)]
struct PendingPlatform(Mutex<Option<Arc<ApplePlatformHttpCompletion>>>);

impl ApplePlatformHttp for PendingPlatform {
    fn execute(&self, _: ApplePlatformHttpRequest, completion: Arc<ApplePlatformHttpCompletion>) {
        *self.0.lock().unwrap() = Some(completion);
    }
}

#[tokio::test]
async fn apple_platform_http_signals_the_same_operation_when_the_request_is_dropped() {
    let adapter = Arc::new(PendingPlatform::default());
    let bridge = PlatformHttpBridge(adapter.clone());
    let mut request = bridge.execute(NativeHttpRequest {
        url: "https://api.example.test/v1/native".parse().unwrap(),
        method: "POST".parse().unwrap(),
        headers: Default::default(),
        body: None,
        timeout: Duration::from_secs(60),
    });
    assert!(futures_util::poll!(&mut request).is_pending());
    let completion = adapter.0.lock().unwrap().take().unwrap();
    assert!(!completion.cancel.is_cancelled());
    drop(request);
    tokio::time::timeout(Duration::from_secs(1), completion.wait_until_finished())
        .await
        .unwrap();
    // A racing platform completion has no receiver after cancellation.
    completion.fail(ApplePlatformHttpFailure::Cancelled);
}
