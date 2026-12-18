//! Bounded waiting for a workload's request permits.
//!
//! Each workload caps its concurrent database work with a semaphore sized to its
//! connection pool. Directus (and its extensions) queue a request until a pool
//! connection is free, so a short burst, such as a client opening several chats
//! at once, is served a little later rather than refused. These helpers keep that
//! behaviour: a request waits up to [`PERMIT_WAIT`] for a permit and is refused
//! (the caller's own 503) only when the workload stays saturated that long.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{OwnedSemaphorePermit, Semaphore, SemaphorePermit};

/// Longest wait for a free permit. It stays well below the 6 s timeout of the
/// Python data-layer client, so a saturated workload still answers with its own
/// error before the caller gives up.
pub(crate) const PERMIT_WAIT: Duration = Duration::from_secs(3);

/// A permit could not be obtained within [`PERMIT_WAIT`] (or the semaphore was closed).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Busy;

/// Bounded `acquire` for a workload semaphore; replaces a fail-fast `try_acquire`.
pub(crate) trait BoundedAcquire {
    /// Wait up to [`PERMIT_WAIT`] for one permit.
    ///
    /// # Errors
    /// [`Busy`] when no permit frees up in time or the semaphore is closed.
    async fn acquire_bounded(&self) -> Result<SemaphorePermit<'_>, Busy>;
}

impl BoundedAcquire for Semaphore {
    async fn acquire_bounded(&self) -> Result<SemaphorePermit<'_>, Busy> {
        match tokio::time::timeout(PERMIT_WAIT, self.acquire()).await {
            Ok(Ok(permit)) => Ok(permit),
            Ok(Err(_)) | Err(_) => Err(Busy),
        }
    }
}

/// Bounded `acquire_owned` for a shared workload semaphore (streaming handlers).
pub(crate) trait BoundedAcquireOwned {
    /// Wait up to [`PERMIT_WAIT`] for one owned permit.
    ///
    /// # Errors
    /// [`Busy`] when no permit frees up in time or the semaphore is closed.
    async fn acquire_owned_bounded(&self) -> Result<OwnedSemaphorePermit, Busy>;
}

impl BoundedAcquireOwned for Arc<Semaphore> {
    async fn acquire_owned_bounded(&self) -> Result<OwnedSemaphorePermit, Busy> {
        match tokio::time::timeout(PERMIT_WAIT, Arc::clone(self).acquire_owned()).await {
            Ok(Ok(permit)) => Ok(permit),
            Ok(Err(_)) | Err(_) => Err(Busy),
        }
    }
}

#[cfg(test)]
#[path = "permits_tests.rs"]
mod permits_tests;
