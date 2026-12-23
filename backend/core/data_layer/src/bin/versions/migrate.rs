//! `openmates-schema migrate`: the one schema job a server runs at every start.
//!
//! One call, one transaction, one advisory lock:
//! 1. Empty database: load the committed baseline dump (`init-empty`) and stamp it.
//! 2. Existing database without a receipt (it predates this tool): adopt it. Every
//!    baseline relation must exist; any other catalog drift is expected (runtime
//!    changes of the old CMS, migrations applied by the retired host ledger) and is
//!    only reported. The receipt then carries the identity of the committed baseline.
//! 3. Apply every numbered migration that has no receipt, in order, and record its
//!    checksum. A changed already-applied file is refused.
//! 4. Seed the first signup invite once, as the old CMS setup job did.
//!
//! Early migrations use plain `CREATE FUNCTION`/`CREATE TABLE`, so they cannot run
//! twice. An adopted database therefore gets a cutoff: the highest migration whose
//! plain-created objects all exist. Migrations up to the cutoff are recorded without
//! running (they were applied in order); later ones run normally.

use std::{env, fs::File, io::Read, path::PathBuf};

use serde_json::Value;
use sqlx::PgConnection;

use super::{
    CATALOG_SQL, CREATE_VERSIONS, baseline, catalog_digest, migration_version, table_exists,
    value_digest,
};
use crate::{
    CREATE_LEDGER, Error, Reference, apply_empty_schema, database_is_empty, digest,
};

const BLOCK_TAG: &str = "$om_schema_migration$";
const INVITE_CODE_MAX: usize = 32;

/// What one `migrate` run did, for the report printed after the commit.
#[derive(Default)]
pub(crate) struct Outcome {
    initialized: bool,
    adopted_database: bool,
    drift: Vec<String>,
    applied: Vec<String>,
    recorded: Vec<String>,
    invite: Option<String>,
}

impl Outcome {
    /// Print the result; the invite code appears here once and is never stored in clear elsewhere.
    pub(crate) fn report(&self) {
        if self.initialized {
            println!("initialized an empty database from the committed baseline");
        }
        if self.adopted_database {
            println!("adopted an existing database; catalog sections differing from the baseline: {}",
                if self.drift.is_empty() { "none".to_owned() } else { self.drift.join(", ") });
        }
        for name in &self.recorded {
            println!("recorded {name} (already applied)");
        }
        for name in &self.applied {
            println!("applied {name}");
        }
        println!(
            "schema is current: {} applied, {} recorded",
            self.applied.len(),
            self.recorded.len()
        );
        if let Some(code) = &self.invite {
            println!("\n==================================");
            println!("IMPORTANT: Use this invite code to create the first user:");
            println!("First Signup Invite Code: {code}");
            println!("After signup, run: openmates server make-admin <email>");
            println!("==================================");
        }
    }
}

struct Entry {
    version: i64,
    name: String,
    sql: String,
    sha: String,
}

async fn exec(connection: &mut PgConnection, sql: &str) -> Result<(), Error> {
    sqlx::raw_sql(sql)
        .execute(&mut *connection)
        .await
        .map_err(|_| Error::Database)?;
    Ok(())
}

async fn catalog_value(connection: &mut PgConnection) -> Result<Value, Error> {
    sqlx::query_scalar(CATALOG_SQL)
        .fetch_one(connection)
        .await
        .map_err(|_| Error::Database)
}

async fn write_receipt(connection: &mut PgConnection, reference: &Reference, catalog: &Value) -> Result<(), Error> {
    let identity = value_digest(connection, catalog).await?;
    exec(connection, CREATE_LEDGER).await?;
    sqlx::query(
        "INSERT INTO openmates_schema.baseline (catalog_sha256, reference_revision)
         VALUES ($1, $2) ON CONFLICT (singleton) DO NOTHING",
    )
    .bind(identity)
    .bind(&reference.source)
    .execute(connection)
    .await
    .map_err(|_| Error::Database)?;
    Ok(())
}

/// Load the baseline dump into an empty database and stamp it.
async fn initialize(connection: &mut PgConnection, reference: &Reference, dump: &[u8]) -> Result<(), Error> {
    if reference.ddl_sha256.as_deref() != Some(digest(connection, dump).await?.as_str()) {
        return Err(Error::SchemaSql);
    }
    apply_empty_schema(connection, dump).await?;
    let actual = catalog_value(connection).await?;
    if reference.fresh_catalog.as_ref() != Some(&actual) {
        return Err(Error::Drift("restored baseline".to_owned()));
    }
    write_receipt(connection, reference, &actual).await
}

/// Stamp a database that predates the tool; report drift, refuse a missing baseline table.
async fn adopt(connection: &mut PgConnection, reference: &Reference, outcome: &mut Outcome) -> Result<(), Error> {
    let actual = catalog_value(connection).await?;
    let wanted = reference.catalog.get("relations").and_then(Value::as_object).ok_or(Error::Reference)?;
    let present = actual.get("relations").and_then(Value::as_object);
    let missing: Vec<&str> = wanted
        .keys()
        .filter(|name| present.is_none_or(|relations| !relations.contains_key(*name)))
        .map(String::as_str)
        .collect();
    if !missing.is_empty() {
        let shown: Vec<&str> = missing.iter().take(12).copied().collect();
        return Err(Error::MissingBaseline(shown.join(", ")));
    }
    let (expected, found) = (reference.catalog.as_object(), actual.as_object());
    if let (Some(expected), Some(found)) = (expected, found) {
        outcome.drift = expected
            .keys()
            .chain(found.keys())
            .filter(|key| expected.get(*key) != found.get(*key))
            .cloned()
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
    }
    outcome.adopted_database = true;
    write_receipt(connection, reference, &reference.catalog).await
}

fn load(files: &[PathBuf]) -> Result<Vec<(i64, String, Vec<u8>)>, Error> {
    let mut entries = Vec::with_capacity(files.len());
    for path in files {
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(Error::MigrationDirectory)?
            .to_owned();
        let mut bytes = Vec::new();
        File::open(path)
            .map_err(|_| Error::MigrationDirectory)?
            .read_to_end(&mut bytes)
            .map_err(|_| Error::MigrationDirectory)?;
        entries.push((migration_version(path)?, name, bytes));
    }
    Ok(entries)
}

/// Objects a migration creates with a plain, non-repeatable `CREATE FUNCTION`/`CREATE TABLE`.
fn plain_objects(sql: &str) -> Vec<(bool, String, String)> {
    let mut objects = Vec::new();
    for line in sql.lines() {
        let line = line.trim_start();
        let (is_function, rest) = if let Some(rest) = line.strip_prefix("CREATE FUNCTION ") {
            (true, rest)
        } else if let Some(rest) = line.strip_prefix("CREATE TABLE ") {
            (false, rest)
        } else {
            continue;
        };
        if rest.starts_with("IF ") {
            continue;
        }
        let token: String = rest
            .chars()
            .take_while(|c| !c.is_whitespace() && *c != '(')
            .filter(|c| *c != '"')
            .collect();
        let (schema, name) = token.split_once('.').unwrap_or(("public", token.as_str()));
        let valid = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
        if valid(schema) && valid(name) {
            objects.push((is_function, schema.to_owned(), name.to_owned()));
        }
    }
    objects
}

async fn object_exists(connection: &mut PgConnection, (is_function, schema, name): &(bool, String, String)) -> Result<bool, Error> {
    let query = if *is_function {
        "SELECT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                         WHERE n.nspname = $1 AND p.proname = $2)"
    } else {
        "SELECT to_regclass($1 || '.' || $2) IS NOT NULL"
    };
    sqlx::query_scalar(query)
        .bind(schema)
        .bind(name)
        .fetch_one(connection)
        .await
        .map_err(|_| Error::Database)
}

/// Highest migration whose plain-created objects all exist (0 when none are installed).
async fn cutoff(connection: &mut PgConnection, entries: &[(i64, String, Vec<u8>)]) -> Result<i64, Error> {
    let mut highest = 0;
    for (version, _, bytes) in entries {
        let sql = std::str::from_utf8(bytes).map_err(|_| Error::MigrationSql)?;
        let objects = plain_objects(sql);
        if objects.is_empty() {
            continue;
        }
        let mut complete = true;
        for object in &objects {
            if !object_exists(connection, object).await? {
                complete = false;
                break;
            }
        }
        if complete {
            highest = *version;
        }
    }
    Ok(highest)
}

async fn record(connection: &mut PgConnection, entry: &Entry) -> Result<(), Error> {
    let catalog = catalog_digest(connection).await?;
    sqlx::query(
        "INSERT INTO openmates_schema.migrations (version, sql_sha256, catalog_sha256) VALUES ($1, $2, $3)",
    )
    .bind(entry.version)
    .bind(&entry.sha)
    .bind(catalog)
    .execute(connection)
    .await
    .map_err(|_| Error::Database)?;
    Ok(())
}

/// Run one migration inside the transaction; a `COMMIT` in the file cannot escape the block.
async fn run_block(connection: &mut PgConnection, sql: &str) -> Result<(), Error> {
    if sql.trim().is_empty() || sql.contains(BLOCK_TAG) {
        return Err(Error::MigrationSql);
    }
    let block = format!("DO {BLOCK_TAG} BEGIN\n{sql}\nEND; {BLOCK_TAG}");
    sqlx::query(&block)
        .execute(&mut *connection)
        .await
        .map_err(|_| Error::MigrationSql)?;
    exec(connection, "SET LOCAL search_path TO pg_catalog; SET LOCAL TIME ZONE 'UTC';").await
}

/// Bring any database to the committed schema and migration set; idempotent.
pub(crate) async fn migrate(
    connection: &mut PgConnection,
    reference: &Reference,
    dump: &[u8],
    files: &[PathBuf],
) -> Result<Outcome, Error> {
    exec(connection, "SET LOCAL statement_timeout = '900s'").await?;
    let mut outcome = Outcome::default();
    let mut adopting = false;
    if table_exists(connection, "openmates_schema.baseline").await? {
        baseline(connection, reference).await?;
    } else if database_is_empty(connection).await? {
        initialize(connection, reference, dump).await?;
        outcome.initialized = true;
    } else {
        adopt(connection, reference, &mut outcome).await?;
        adopting = true;
    }
    sqlx::query(CREATE_VERSIONS)
        .execute(&mut *connection)
        .await
        .map_err(|_| Error::Database)?;

    let loaded = load(files)?;
    let skip_through = if adopting { cutoff(connection, &loaded).await? } else { 0 };
    let recorded: Vec<(i64, String)> =
        sqlx::query_as("SELECT version, sql_sha256 FROM openmates_schema.migrations")
            .fetch_all(&mut *connection)
            .await
            .map_err(|_| Error::Database)?;
    let newest = recorded.iter().map(|(version, _)| *version).max().unwrap_or(0);
    for (version, name, bytes) in loaded {
        let sha = digest(connection, &bytes).await?;
        if let Some((_, prior)) = recorded.iter().find(|(known, _)| *known == version) {
            if *prior != sha {
                return Err(Error::MigrationChecksum);
            }
            continue;
        }
        if version < newest {
            return Err(Error::MigrationOrder);
        }
        let sql = String::from_utf8(bytes).map_err(|_| Error::MigrationSql)?;
        let entry = Entry { version, name, sql, sha };
        if version <= skip_through {
            record(connection, &entry).await?;
            outcome.recorded.push(entry.name);
        } else {
            run_block(connection, &entry.sql).await?;
            record(connection, &entry).await?;
            outcome.applied.push(entry.name);
        }
    }
    outcome.invite = seed_first_invite(connection, outcome.initialized).await?;
    Ok(outcome)
}

fn random_digits() -> Result<String, Error> {
    let mut source = File::open("/dev/urandom").map_err(|_| Error::Invite)?;
    let mut code = String::with_capacity(14);
    let mut buffer = [0_u8; 64];
    let mut count = 0;
    while count < 12 {
        source.read_exact(&mut buffer).map_err(|_| Error::Invite)?;
        for byte in buffer {
            // 252 is the largest multiple of nine below 256, so every digit is equally likely.
            if byte < 252 && count < 12 {
                if count > 0 && count % 4 == 0 {
                    code.push('-');
                }
                code.push(char::from(b'1' + byte % 9));
                count += 1;
            }
        }
    }
    Ok(code)
}

/// The first signup invite this run must store, when the signup mode needs one.
///
/// Same rules as the retired CMS setup job: seeded on a fresh install, or on a retry
/// while nobody has signed up and no invite exists; never again once an account exists.
async fn seed_first_invite(connection: &mut PgConnection, newly_created: bool) -> Result<Option<String>, Error> {
    let mode = env::var("SELF_HOST_SIGNUP_MODE").unwrap_or_else(|_| "invite_only".to_owned());
    if !matches!(mode.trim().to_lowercase().as_str(), "invite_only" | "invite_and_domain") {
        return Ok(None);
    }
    if !table_exists(connection, "public.invite_codes").await? {
        return Ok(None);
    }
    let account_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM public.directus_users WHERE hashed_email IS NOT NULL)",
    )
    .fetch_one(&mut *connection)
    .await
    .map_err(|_| Error::Database)?;
    if !newly_created && account_exists {
        return Ok(None);
    }
    let installer = env::var("SELF_HOST_FIRST_INVITE_CODE").ok().filter(|code| !code.is_empty());
    let code = if let Some(code) = installer {
        if code.len() > INVITE_CODE_MAX || !code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err(Error::Invite);
        }
        let known: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM public.invite_codes WHERE code = $1)")
            .bind(&code)
            .fetch_one(&mut *connection)
            .await
            .map_err(|_| Error::Database)?;
        if known {
            return Ok(None);
        }
        code
    } else {
        let any: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM public.invite_codes)")
            .fetch_one(&mut *connection)
            .await
            .map_err(|_| Error::Database)?;
        if !newly_created && any {
            return Ok(None);
        }
        random_digits()?
    };
    sqlx::query(
        "INSERT INTO public.invite_codes (id, code, remaining_uses, is_admin)
         VALUES (gen_random_uuid(), $1, 1, false)",
    )
    .bind(&code)
    .execute(connection)
    .await
    .map_err(|_| Error::Invite)?;
    Ok(Some(code))
}

#[cfg(test)]
#[path = "migrate_tests.rs"]
mod tests;
