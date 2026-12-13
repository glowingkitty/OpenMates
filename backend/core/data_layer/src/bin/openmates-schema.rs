//! Checks an installed Postgres catalog before taking schema ownership.
//! This one-off migration executable uses credentials separate from the data service.
//! The baseline receipt changes only migration metadata after a verified match.

use std::{env, fs::File, io::Read, path::PathBuf, str::FromStr};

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
}

#[derive(Error, Debug)]
enum Error {
    #[error("usage: openmates-schema verify|stamp <catalog.json>")]
    Usage,
    #[error("the expected catalog is invalid or too large")]
    Reference,
    #[error("OPENMATES_SCHEMA_DATABASE_URL is missing or invalid")]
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
    let [mode, path] = args.as_slice() else {
        return Err(Error::Usage);
    };
    let stamp = match mode.to_str() {
        Some("stamp") => true,
        Some("verify") => false,
        _ => return Err(Error::Usage),
    };
    let mut bytes = Vec::new();
    File::open(PathBuf::from(path))
        .map_err(|_| Error::Reference)?
        .take(MAX_CATALOG_SIZE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Error::Reference)?;
    if bytes.len() as u64 > MAX_CATALOG_SIZE {
        return Err(Error::Reference);
    }
    let reference: Reference = serde_json::from_slice(&bytes).map_err(|_| Error::Reference)?;
    let expected = reference.catalog.as_object().ok_or(Error::Reference)?;
    if reference.source.len() != 40
        || !reference
            .source
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
        || expected.is_empty()
    {
        return Err(Error::Reference);
    }

    let url =
        Zeroizing::new(env::var("OPENMATES_SCHEMA_DATABASE_URL").map_err(|_| Error::DatabaseUrl)?);
    let options = PgConnectOptions::from_str(&url)
        .map_err(|_| Error::DatabaseUrl)?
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

    let isolation = if stamp {
        "BEGIN ISOLATION LEVEL REPEATABLE READ"
    } else {
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
    };
    let mut tx = conn
        .begin_with(isolation)
        .await
        .map_err(|_| Error::Database)?;
    let actual: Value = sqlx::query_scalar(CATALOG_SQL)
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| Error::Database)?;
    let actual = actual.as_object().ok_or(Error::Database)?;
    if expected != actual {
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
        let catalog_bytes = serde_json::to_vec(&reference.catalog).map_err(|_| Error::Reference)?;
        let digest: String = sqlx::query_scalar("SELECT encode(sha256($1::bytea), 'hex')")
            .bind(catalog_bytes)
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| Error::Database)?;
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
