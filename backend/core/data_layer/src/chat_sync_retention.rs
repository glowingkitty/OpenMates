//! Schedule bounded pruning of the chat sync replay log.

use std::time::Duration;

use tokio::time::{Instant, MissedTickBehavior, interval_at};

use super::{StartupError, optional_secret, postgres};

/// Start the retention workload when its execute-only login is provisioned.
pub(crate) async fn configure() -> Result<(), StartupError> {
    let Some(url) = optional_secret("OPENMATES_DATA_CHAT_SYNC_RETENTION_DATABASE_URL")? else {
        return Ok(());
    };
    let pool = postgres::connect_read_write_workload(&url, 1).await?;
    // Let either scheduler claim the next hourly slot without waiting a full
    // hour after a restart. The database enforces the hourly bound.
    tokio::spawn(async move {
        let mut timer = interval_at(Instant::now(), Duration::from_secs(60));
        timer.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            timer.tick().await;
            if sqlx::query("SELECT public.openmates_run_rust_chat_sync_retention()")
                .execute(&pool)
                .await
                .is_err()
            {
                eprintln!("chat sync retention deferred");
            }
        }
    });
    Ok(())
}
