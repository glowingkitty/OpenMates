//! Bounded permit waits: a burst queues briefly, a saturated workload is refused.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::Semaphore;

use super::{BoundedAcquire, BoundedAcquireOwned, Busy, PERMIT_WAIT};

#[tokio::test(start_paused = true)]
async fn waits_for_a_permit_freed_during_a_burst() {
    let permits = Arc::new(Semaphore::new(1));
    let held = permits
        .clone()
        .acquire_owned()
        .await
        .expect("open semaphore");
    let release = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        drop(held);
    });
    // try_acquire would refuse here; the bounded wait gets the freed permit.
    assert!(permits.try_acquire().is_err());
    assert!(permits.acquire_bounded().await.is_ok());
    release.await.expect("release task");
}

#[tokio::test(start_paused = true)]
async fn refuses_when_the_workload_stays_saturated() {
    let permits = Semaphore::new(1);
    let _held = permits.acquire().await.expect("open semaphore");
    let started = tokio::time::Instant::now();
    assert_eq!(permits.acquire_bounded().await.err(), Some(Busy));
    assert!(started.elapsed() >= PERMIT_WAIT);
}

#[tokio::test(start_paused = true)]
async fn owned_permits_wait_the_same_way() {
    let permits = Arc::new(Semaphore::new(1));
    let held = permits
        .clone()
        .acquire_owned()
        .await
        .expect("open semaphore");
    assert_eq!(permits.acquire_owned_bounded().await.err(), Some(Busy));
    drop(held);
    assert!(permits.acquire_owned_bounded().await.is_ok());
}

#[tokio::test]
async fn closed_semaphore_is_busy() {
    let permits = Semaphore::new(1);
    permits.close();
    assert_eq!(permits.acquire_bounded().await.err(), Some(Busy));
}
