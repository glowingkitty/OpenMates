//! Append existing audit history as part of the application write transaction.

use serde_json::Value;
use sqlx::{PgConnection, types::Json};

/// Existing per-collection accountability policy.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Audit {
    Disabled,
    Activity,
    Revisions,
}

impl Audit {
    /// Read the collection policy from the schema metadata used by Directus.
    pub(crate) async fn load(
        conn: &mut PgConnection,
        collection: &str,
    ) -> Result<Self, sqlx::Error> {
        // Existing gateway deployments can start before this migration is
        // provisioned. The dev switch requires the audit setting for newly
        // routed writes. Once enabled, a missing audit schema fails closed.
        if std::env::var("OPENMATES_DATA_WRITE_ACCOUNTABILITY").as_deref() != Ok("required") {
            return Ok(Self::Disabled);
        }
        let mode =
            sqlx::query_scalar::<_, Option<String>>("SELECT public.openmates_data_audit_mode($1)")
                .bind(collection)
                .fetch_one(conn)
                .await?;
        match mode.as_deref() {
            None => Ok(Self::Disabled),
            Some("all") => Ok(Self::Revisions),
            Some("activity") => Ok(Self::Activity),
            Some(_) => Err(sqlx::Error::Protocol(
                "unrecognized collection audit policy".into(),
            )),
        }
    }

    /// Commit the audit record only if the caller's mutation also commits.
    pub(crate) async fn append(
        self,
        conn: &mut PgConnection,
        collection: &str,
        key: &str,
        action: &str,
        revision: Option<(&Value, &Value)>,
    ) -> Result<(), sqlx::Error> {
        if self == Self::Disabled {
            return Ok(());
        }
        sqlx::query("SELECT public.openmates_data_append_audit($1, $2, $3, $4::json, $5::json)")
            .bind(collection)
            .bind(key)
            .bind(action)
            .bind(revision.map(|(snapshot, _)| Json(snapshot)))
            .bind(revision.map(|(_, delta)| Json(delta)))
            .execute(conn)
            .await?;
        Ok(())
    }
}
