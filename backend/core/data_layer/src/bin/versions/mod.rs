//! Ordered forward migrations after a reviewed OpenMates schema baseline.
//! The CLI holds the database migration lock. A migration and its receipt commit together.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde_json::Value;
use sqlx::PgConnection;

mod migrate;

use super::{CATALOG_SQL, Error, Reference, digest, read_bounded};

pub(super) use migrate::migrate;

const CREATE_VERSIONS: &str = "
    CREATE TABLE IF NOT EXISTS openmates_schema.migrations (
        version bigint PRIMARY KEY CHECK (version > 0),
        sql_sha256 text NOT NULL,
        catalog_sha256 text NOT NULL
    )
";

async fn table_exists(connection: &mut PgConnection, name: &str) -> Result<bool, Error> {
    sqlx::query_scalar("SELECT to_regclass($1) IS NOT NULL")
        .bind(name)
        .fetch_one(connection)
        .await
        .map_err(|_| Error::Database)
}

async fn catalog_digest(connection: &mut PgConnection) -> Result<String, Error> {
    let catalog: Value = sqlx::query_scalar(CATALOG_SQL)
        .fetch_one(&mut *connection)
        .await
        .map_err(|_| Error::Database)?;
    value_digest(connection, &catalog).await
}

async fn value_digest(connection: &mut PgConnection, value: &Value) -> Result<String, Error> {
    let bytes = serde_json::to_vec(value).map_err(|_| Error::Reference)?;
    digest(connection, &bytes).await
}

async fn baseline(connection: &mut PgConnection, reference: &Reference) -> Result<String, Error> {
    if !table_exists(connection, "openmates_schema.baseline").await? {
        return Err(Error::Unstamped);
    }
    let stored: String =
        sqlx::query_scalar("SELECT catalog_sha256 FROM openmates_schema.baseline WHERE singleton")
            .fetch_optional(&mut *connection)
            .await
            .map_err(|_| Error::Database)?
            .ok_or(Error::Unstamped)?;
    if stored == value_digest(connection, &reference.catalog).await? {
        return Ok(stored);
    }
    if let Some(fresh_catalog) = &reference.fresh_catalog
        && stored == value_digest(connection, fresh_catalog).await?
    {
        return Ok(stored);
    }
    Err(Error::DifferentBaseline)
}

async fn latest(connection: &mut PgConnection) -> Result<Option<(i64, String)>, Error> {
    sqlx::query_as(
        "SELECT version, catalog_sha256 FROM openmates_schema.migrations ORDER BY version DESC LIMIT 1",
    )
    .fetch_optional(connection)
    .await
    .map_err(|_| Error::Database)
}

/// Check the exact catalog of an already migrated database, if a version exists.
pub(super) async fn verify(
    connection: &mut PgConnection,
    reference: &Reference,
) -> Result<bool, Error> {
    if !table_exists(connection, "openmates_schema.migrations").await? {
        return Ok(false);
    }
    let Some((_, expected)) = latest(connection).await? else {
        return Ok(false);
    };
    baseline(connection, reference).await?;
    if catalog_digest(connection).await? != expected {
        return Err(Error::MigrationDrift);
    }
    Ok(true)
}

fn migration_version(path: &Path) -> Result<i64, Error> {
    let file = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(Error::Usage)?;
    let name = file.strip_suffix(".sql").ok_or(Error::Usage)?;
    let (version, label) = name.split_once('_').ok_or(Error::Usage)?;
    if label.is_empty() || !version.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(Error::MigrationOrder);
    }
    version
        .parse::<i64>()
        .ok()
        .filter(|version| *version > 0)
        .ok_or(Error::MigrationOrder)
}

/// Read a numbered migration set that may skip retired numbers; versions stay unique and ascending.
pub(super) fn directory_sparse(path: &Path) -> Result<Vec<PathBuf>, Error> {
    let mut files = Vec::new();
    for entry in fs::read_dir(path).map_err(|_| Error::MigrationDirectory)? {
        let path = entry.map_err(|_| Error::MigrationDirectory)?.path();
        if path.extension().is_none_or(|extension| extension != "sql") {
            continue;
        }
        if !path.is_file() {
            return Err(Error::MigrationDirectory);
        }
        files.push((migration_version(&path)?, path));
    }
    if files.is_empty() {
        return Err(Error::MigrationDirectory);
    }
    files.sort_unstable_by_key(|(version, _)| *version);
    if files.windows(2).any(|pair| pair[0].0 == pair[1].0) {
        return Err(Error::MigrationOrder);
    }
    Ok(files.into_iter().map(|(_, path)| path).collect())
}

/// Apply one ordered SQL file, or confirm that an exact retry is already recorded.
///
/// `strict` demands the next number; a whole-directory run only demands ascending versions
/// because retired numbers leave gaps.
pub(super) async fn apply(
    connection: &mut PgConnection,
    reference: &Reference,
    path: &Path,
    strict: bool,
) -> Result<i64, Error> {
    let version = migration_version(path)?;
    let bytes = read_bounded(path.to_path_buf())?;
    let sql = std::str::from_utf8(&bytes).map_err(|_| Error::MigrationSql)?;
    let tag = "$om_schema_migration$";
    if sql.trim().is_empty() || sql.contains(tag) {
        return Err(Error::MigrationSql);
    }
    let original = baseline(connection, reference).await?;
    sqlx::query(CREATE_VERSIONS)
        .execute(&mut *connection)
        .await
        .map_err(|_| Error::Database)?;
    let (current_version, current_catalog) = latest(connection).await?.unwrap_or((0, original));
    if catalog_digest(connection).await? != current_catalog {
        return Err(Error::MigrationDrift);
    }
    let checksum = digest(connection, &bytes).await?;
    if version <= current_version {
        let prior: Option<String> = sqlx::query_scalar(
            "SELECT sql_sha256 FROM openmates_schema.migrations WHERE version = $1",
        )
        .bind(version)
        .fetch_optional(&mut *connection)
        .await
        .map_err(|_| Error::Database)?;
        return if prior.as_deref() == Some(checksum.as_str()) {
            Ok(current_version)
        } else {
            Err(Error::MigrationChecksum)
        };
    }
    if strict && current_version.checked_add(1) != Some(version) {
        return Err(Error::MigrationOrder);
    }

    // PostgreSQL forbids transaction control inside this block when it runs in
    // an explicit transaction. The reviewed SQL cannot commit before its receipt.
    let block = format!("DO {tag} BEGIN\n{sql}\nEND; {tag}");
    sqlx::query(&block)
        .execute(&mut *connection)
        .await
        .map_err(|_| Error::MigrationSql)?;
    sqlx::raw_sql("SET LOCAL search_path TO pg_catalog; SET LOCAL TIME ZONE 'UTC';")
        .execute(&mut *connection)
        .await
        .map_err(|_| Error::Database)?;
    let resulting_catalog = catalog_digest(connection).await?;
    sqlx::query(
        "INSERT INTO openmates_schema.migrations (version, sql_sha256, catalog_sha256)
         VALUES ($1, $2, $3)",
    )
    .bind(version)
    .bind(checksum)
    .bind(resulting_catalog)
    .execute(connection)
    .await
    .map_err(|_| Error::Database)?;
    Ok(version)
}
