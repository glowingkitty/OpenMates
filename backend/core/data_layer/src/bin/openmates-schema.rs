//! Checks an installed Postgres catalog before taking schema ownership.
//! This one-off migration executable uses credentials separate from the data service.
//! The baseline receipt changes only migration metadata after a verified match.

mod versions;

use std::{env, ffi::OsString, fs::File, io::Read, path::PathBuf, str::FromStr};

use serde::Deserialize;
use serde_json::Value;
use sqlx::{ConnectOptions, Connection, PgConnection, postgres::PgConnectOptions};
use thiserror::Error;
use zeroize::Zeroizing;

const CATALOG_SQL: &str = include_str!("../../catalog.sql");
const MAX_CATALOG_SIZE: u64 = 32 * 1024 * 1024;
const MIGRATION_LOCK: i64 = 0x4f4d_5343_4845_4d41;

const CREATE_LEDGER: &str = "
    CREATE SCHEMA IF NOT EXISTS openmates_schema;
    CREATE TABLE IF NOT EXISTS openmates_schema.baseline (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        catalog_sha256 text NOT NULL,
        reference_revision text NOT NULL
    );
";

#[derive(Deserialize)]
struct Reference {
    source: String,
    catalog: Value,
    fresh_catalog: Option<Value>,
    ddl_sha256: Option<String>,
}

#[derive(Error, Debug)]
enum Error {
    #[error(
        "usage: openmates-schema verify|stamp <catalog.json>, init-empty <catalog.json> <schema.sql>, apply <catalog.json> <0001_name.sql>, apply-all <catalog.json> <migration-directory>, or migrate [<catalog.json> <schema.sql> <migration-directory>]"
    )]
    Usage,
    #[error("the expected catalog is invalid or too large")]
    Reference,
    #[error("OPENMATES_SCHEMA_DATABASE_URL (or the OPENMATES_SCHEMA_DATABASE_HOST/USER/PASSWORD/NAME parts) is missing or invalid")]
    DatabaseUrl,
    #[error("could not connect to the migration database")]
    Connect,
    #[error("schema query failed")]
    Database,
    #[error("another schema operation holds the migration lock")]
    Locked,
    #[error("installed schema differs in these catalog sections: {0}")]
    Drift(String),
    #[error("the database is already stamped with a different catalog")]
    DifferentBaseline,
    #[error("schema initialization requires an empty database")]
    ExistingSchema,
    #[error("schema SQL differs from the reviewed DDL or contains unexpected dump directives")]
    SchemaSql,
    #[error("the database has no baseline receipt")]
    Unstamped,
    #[error("migration version is invalid or out of sequence")]
    MigrationOrder,
    #[error("the migration directory is unreadable or has no regular SQL files")]
    MigrationDirectory,
    #[error("the already applied migration has a different checksum")]
    MigrationChecksum,
    #[error("installed schema differs from the last version receipt")]
    MigrationDrift,
    #[error("migration SQL failed and was rolled back")]
    MigrationSql,
    #[error("the existing database lacks baseline tables: {0}")]
    MissingBaseline(String),
    #[error("the first signup invite could not be stored or its setting is invalid")]
    Invite,
}

/// Paths of one `migrate` run; the defaults are the ones the data-layer image ships.
struct MigrateJob {
    catalog: OsString,
    schema: OsString,
    directory: PathBuf,
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Error> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let migrate_job = match args.as_slice() {
        [mode] if mode == "migrate" => Some(MigrateJob {
            catalog: "/schema/catalog.json".into(),
            schema: "/schema/postgres-schema.sql".into(),
            directory: PathBuf::from("/migrations"),
        }),
        [mode, catalog, schema, directory] if mode == "migrate" => Some(MigrateJob {
            catalog: catalog.clone(),
            schema: schema.clone(),
            directory: PathBuf::from(directory),
        }),
        _ => None,
    };
    let (path, stamp, schema, migrations) = if let Some(job) = &migrate_job {
        (&job.catalog, false, None, None)
    } else {
        match args.as_slice() {
            [mode, path] if mode == "verify" => (path, false, None, None),
            [mode, path] if mode == "stamp" => (path, true, None, None),
            [mode, path, schema] if mode == "init-empty" => (path, true, Some(schema), None),
            [mode, path, migration] if mode == "apply" => {
                (path, false, None, Some((vec![PathBuf::from(migration)], true)))
            }
            [mode, path, directory] if mode == "apply-all" => (
                path,
                false,
                None,
                Some((versions::directory_sparse(&PathBuf::from(directory))?, false)),
            ),
            _ => return Err(Error::Usage),
        }
    };
    let bytes = read_bounded(PathBuf::from(path))?;
    let reference: Reference = serde_json::from_slice(&bytes).map_err(|_| Error::Reference)?;
    let expected = if schema.is_some() {
        reference.fresh_catalog.as_ref().and_then(Value::as_object)
    } else {
        reference.catalog.as_object()
    }
    .ok_or(Error::Reference)?;
    if reference.source.len() != 40
        || !reference
            .source
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
        || expected.is_empty()
    {
        return Err(Error::Reference);
    }

    let options = connect_options()?
        .application_name("openmates-schema")
        .options([
            ("search_path", "pg_catalog"),
            ("timezone", "UTC"),
            ("lock_timeout", "2000"),
            ("statement_timeout", "30000"),
        ])
        .disable_statement_logging();
    let mut conn = PgConnection::connect_with(&options)
        .await
        .map_err(|_| Error::Connect)?;
    let acquired: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(MIGRATION_LOCK)
        .fetch_one(&mut conn)
        .await
        .map_err(|_| Error::Database)?;
    if !acquired {
        return Err(Error::Locked);
    }

    let isolation = if stamp || migrations.is_some() || migrate_job.is_some() {
        "BEGIN ISOLATION LEVEL REPEATABLE READ"
    } else {
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
    };
    let mut tx = conn
        .begin_with(isolation)
        .await
        .map_err(|_| Error::Database)?;
    if let Some(job) = &migrate_job {
        let schema_bytes = read_bounded(PathBuf::from(&job.schema))?;
        let files = versions::directory_sparse(&job.directory)?;
        let outcome = versions::migrate(&mut tx, &reference, &schema_bytes, &files).await?;
        tx.commit().await.map_err(|_| Error::Database)?;
        outcome.report();
        return Ok(());
    }
    if let Some((paths, strict)) = migrations {
        let mut version = 0;
        for path in paths {
            version = versions::apply(&mut tx, &reference, &path, strict).await?;
        }
        tx.commit().await.map_err(|_| Error::Database)?;
        println!("Postgres schema verified at migration {version}");
        return Ok(());
    }
    if !stamp && versions::verify(&mut tx, &reference).await? {
        tx.commit().await.map_err(|_| Error::Database)?;
        println!("Postgres catalog matches the last migration receipt");
        return Ok(());
    }
    if let Some(schema_path) = schema {
        let schema_bytes = read_bounded(PathBuf::from(schema_path))?;
        if reference.ddl_sha256.as_deref() != Some(digest(&mut tx, &schema_bytes).await?.as_str()) {
            return Err(Error::SchemaSql);
        }
        apply_empty_schema(&mut tx, &schema_bytes).await?;
    }

    let actual: Value = sqlx::query_scalar(CATALOG_SQL)
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| Error::Database)?;
    let actual = actual.as_object().ok_or(Error::Database)?;
    let fresh_match = schema.is_none()
        && reference.fresh_catalog.as_ref().and_then(Value::as_object) == Some(actual);
    if expected != actual && !fresh_match {
        let sections: std::collections::BTreeSet<_> = expected
            .keys()
            .chain(actual.keys())
            .filter(|key| expected.get(*key) != actual.get(*key))
            .map(String::as_str)
            .collect();
        return Err(Error::Drift(
            sections.into_iter().collect::<Vec<_>>().join(", "),
        ));
    }

    if stamp {
        let catalog_bytes = serde_json::to_vec(actual).map_err(|_| Error::Reference)?;
        let digest = digest(&mut tx, &catalog_bytes).await?;
        sqlx::raw_sql(CREATE_LEDGER)
            .execute(&mut *tx)
            .await
            .map_err(|_| Error::Database)?;
        sqlx::query(
            "INSERT INTO openmates_schema.baseline (catalog_sha256, reference_revision)
             VALUES ($1, $2) ON CONFLICT (singleton) DO NOTHING",
        )
        .bind(&digest)
        .bind(&reference.source)
        .execute(&mut *tx)
        .await
        .map_err(|_| Error::Database)?;
        let stored: String = sqlx::query_scalar(
            "SELECT catalog_sha256 FROM openmates_schema.baseline WHERE singleton",
        )
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| Error::Database)?;
        if stored != digest {
            return Err(Error::DifferentBaseline);
        }
    }

    tx.commit().await.map_err(|_| Error::Database)?;
    println!(
        "Postgres catalog matches reviewed source {}",
        reference.source
    );
    Ok(())
}

fn read_bounded(path: PathBuf) -> Result<Vec<u8>, Error> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| Error::Reference)?
        .take(MAX_CATALOG_SIZE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Error::Reference)?;
    if bytes.len() as u64 > MAX_CATALOG_SIZE {
        return Err(Error::Reference);
    }
    Ok(bytes)
}

async fn digest(connection: &mut PgConnection, bytes: &[u8]) -> Result<String, Error> {
    sqlx::query_scalar("SELECT encode(sha256($1::bytea), 'hex')")
        .bind(bytes)
        .fetch_one(connection)
        .await
        .map_err(|_| Error::Database)
}

/// True when the database holds no application objects, so the baseline may be loaded.
async fn database_is_empty(connection: &mut PgConnection) -> Result<bool, Error> {
    sqlx::query_scalar(
        "SELECT NOT EXISTS (
             SELECT 1 FROM pg_namespace
              WHERE nspname NOT IN ('pg_catalog', 'information_schema', 'public')
                AND left(nspname, 3) <> 'pg_'
         )
         AND NOT EXISTS (
             SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace
         )
         AND NOT EXISTS (
             SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
         )
         AND NOT EXISTS (
             SELECT 1 FROM pg_type WHERE typnamespace = 'public'::regnamespace
         )
         AND NOT EXISTS (
             SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql'
         )",
    )
    .fetch_one(connection)
    .await
    .map_err(|_| Error::Database)
}

async fn apply_empty_schema(connection: &mut PgConnection, bytes: &[u8]) -> Result<(), Error> {
    // An interrupted install or an unfamiliar schema must be reconciled in place.
    if !database_is_empty(&mut *connection).await? {
        return Err(Error::ExistingSchema);
    }
    let dump = std::str::from_utf8(bytes).map_err(|_| Error::SchemaSql)?;
    let mut ddl = String::with_capacity(dump.len());
    for line in dump.lines() {
        // Patched pg_dump uses these guards only when psql interprets the dump.
        if line.starts_with("\\restrict ") || line.starts_with("\\unrestrict ") {
            continue;
        }
        if line.trim_start().starts_with('\\') {
            return Err(Error::SchemaSql);
        }
        ddl.push_str(line);
        ddl.push('\n');
    }
    sqlx::raw_sql(&ddl)
        .execute(&mut *connection)
        .await
        .map_err(|_| Error::Database)?;
    sqlx::raw_sql("SET LOCAL search_path TO pg_catalog; SET LOCAL TIME ZONE 'UTC';")
        .execute(&mut *connection)
        .await
        .map_err(|_| Error::Database)?;
    Ok(())
}

/// Connection options from `OPENMATES_SCHEMA_DATABASE_URL`, or else from the
/// separate HOST/USER/PASSWORD/NAME variables. Compose cannot percent-encode a
/// password into a URL, so the self-host `schema` service passes the parts.
fn connect_options() -> Result<PgConnectOptions, Error> {
    if let Ok(url) = env::var("OPENMATES_SCHEMA_DATABASE_URL").map(Zeroizing::new) {
        return PgConnectOptions::from_str(&url).map_err(|_| Error::DatabaseUrl);
    }
    let part = |name: &str| {
        env::var(format!("OPENMATES_SCHEMA_DATABASE_{name}"))
            .ok()
            .filter(|v| !v.is_empty())
            .map(Zeroizing::new)
            .ok_or(Error::DatabaseUrl)
    };
    let password = part("PASSWORD")?;
    Ok(PgConnectOptions::new()
        .host(&part("HOST")?)
        .port(5432)
        .username(&part("USER")?)
        .password(&password)
        .database(&part("NAME")?))
}
