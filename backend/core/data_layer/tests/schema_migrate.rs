//! End-to-end checks of `openmates-schema migrate` against a throwaway Postgres.
//!
//! Uses `OPENMATES_TEST_POSTGRES_BASE` (for example `postgres://user:pw@127.0.0.1:5432`, a role
//! that may create databases). Without it the test installs and starts a local PostgreSQL with
//! sudo, which only a disposable E2B or CI sandbox allows. Each case gets its own database.

use std::{fs, path::Path, process::Command, sync::OnceLock};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection};

const CATALOG_SQL: &str = include_str!("../catalog.sql");
const BASELINE: &str = "CREATE TABLE public.directus_users (id uuid PRIMARY KEY, hashed_email text);\n\
CREATE TABLE public.invite_codes (id uuid PRIMARY KEY, code varchar(32) UNIQUE, remaining_uses integer, is_admin boolean);\n";
const FIRST: &str = "SET LOCAL search_path TO pg_catalog;\n\
CREATE FUNCTION public.om_probe_one() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;\n";
const THIRD: &str = "SET LOCAL search_path TO pg_catalog;\n\
CREATE OR REPLACE FUNCTION public.om_probe_three() RETURNS integer LANGUAGE sql AS $$ SELECT 3 $$;\n";

fn shell(script: &str) {
    let status = Command::new("bash").arg("-c").arg(script).status().expect("bash");
    assert!(status.success(), "sandbox PostgreSQL setup failed: {script}");
}

/// Base URL of the test server; starts a sandbox-local PostgreSQL once when none is given.
fn base() -> String {
    static BASE: OnceLock<String> = OnceLock::new();
    BASE.get_or_init(|| {
        if let Ok(url) = std::env::var("OPENMATES_TEST_POSTGRES_BASE") {
            return url;
        }
        shell("command -v pg_lsclusters >/dev/null || (sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql >/dev/null)");
        shell("sudo service postgresql start; for i in $(seq 30); do sudo -u postgres psql -Atc 'select 1' >/dev/null 2>&1 && break; sleep 1; done");
        shell("sudo -u postgres psql -Atc \"DO \\$\\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='om_test') THEN CREATE ROLE om_test SUPERUSER LOGIN PASSWORD 'om_test'; END IF; END \\$\\$\"");
        "postgres://om_test:om_test@127.0.0.1:5432".to_owned()
    })
    .clone()
}

async fn connect(database: &str) -> PgConnection {
    PgConnection::connect(&format!("{}/{database}", base())).await.expect("connect")
}

async fn create_database(name: &str) {
    let mut admin = connect("postgres").await;
    sqlx::query(&format!("DROP DATABASE IF EXISTS {name}")).execute(&mut admin).await.expect("drop");
    sqlx::query(&format!("CREATE DATABASE {name}")).execute(&mut admin).await.expect("create");
}

struct Fixture {
    dir: tempdir::Dir,
}

mod tempdir {
    //! Minimal scratch directory removed on drop.
    pub struct Dir(pub std::path::PathBuf);
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

async fn fixture(tag: &str) -> Fixture {
    let root = std::env::temp_dir().join(format!("om-schema-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("migrations")).expect("dirs");
    fs::write(root.join("postgres-schema.sql"), BASELINE).expect("schema");
    fs::write(root.join("migrations/0001_one.sql"), FIRST).expect("m1");
    fs::write(root.join("migrations/0003_three.sql"), THIRD).expect("m3");
    let scratch = format!("om_schema_ref_{tag}");
    create_database(&scratch).await;
    let mut conn = connect(&scratch).await;
    sqlx::raw_sql(BASELINE).execute(&mut conn).await.expect("baseline");
    let catalog: Value = sqlx::query_scalar(CATALOG_SQL).fetch_one(&mut conn).await.expect("catalog");
    let reference = json!({
        "source": "0123456789abcdef0123456789abcdef01234567",
        "catalog": catalog, "fresh_catalog": catalog,
        "ddl_sha256": format!("{:x}", Sha256::digest(BASELINE.as_bytes())),
    });
    fs::write(root.join("catalog.json"), reference.to_string()).expect("catalog.json");
    Fixture { dir: tempdir::Dir(root) }
}

fn migrate(fixture: &Fixture, database: &str, invite: Option<&str>) -> (bool, String, String) {
    let root: &Path = &fixture.dir.0;
    let mut command = Command::new(env!("CARGO_BIN_EXE_openmates-schema"));
    command
        .arg("migrate")
        .arg(root.join("catalog.json"))
        .arg(root.join("postgres-schema.sql"))
        .arg(root.join("migrations"))
        .env("OPENMATES_SCHEMA_DATABASE_URL", format!("{}/{database}", base()))
        .env_remove("SELF_HOST_FIRST_INVITE_CODE");
    if let Some(code) = invite {
        command.env("SELF_HOST_FIRST_INVITE_CODE", code);
    }
    let output = command.output().expect("run tool");
    (
        output.status.success(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
}

async fn count(database: &str, sql: &str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(&mut connect(database).await).await.expect("count")
}

#[tokio::test]
async fn empty_database_is_initialized_migrated_and_seeded_once() {
    let fx = fixture("empty").await;
    create_database("om_schema_empty").await;
    let (ok, out, err) = migrate(&fx, "om_schema_empty", None);
    assert!(ok, "{err}");
    assert!(out.contains("applied 0001_one.sql") && out.contains("applied 0003_three.sql"));
    assert!(out.contains("First Signup Invite Code: "));
    assert_eq!(count("om_schema_empty", "SELECT count(*) FROM openmates_schema.migrations").await, 2);
    assert_eq!(count("om_schema_empty", "SELECT count(*) FROM public.invite_codes").await, 1);
    let (ok, out, err) = migrate(&fx, "om_schema_empty", None);
    assert!(ok, "{err}");
    assert!(out.contains("0 applied") && !out.contains("Invite Code"));
    assert_eq!(count("om_schema_empty", "SELECT count(*) FROM public.invite_codes").await, 1);
}

#[tokio::test]
async fn changed_applied_migration_is_refused() {
    let fx = fixture("changed").await;
    create_database("om_schema_changed").await;
    assert!(migrate(&fx, "om_schema_changed", Some("INSTALLER-1")).0);
    fs::write(fx.dir.0.join("migrations/0001_one.sql"), format!("{FIRST}-- edited\n")).expect("edit");
    let (ok, _, err) = migrate(&fx, "om_schema_changed", None);
    assert!(!ok && err.contains("different checksum"), "{err}");
}

#[tokio::test]
async fn existing_database_is_adopted_and_applied_migrations_are_recorded() {
    let fx = fixture("adopt").await;
    create_database("om_schema_adopt").await;
    let mut conn = connect("om_schema_adopt").await;
    sqlx::raw_sql(BASELINE).execute(&mut conn).await.expect("baseline");
    sqlx::raw_sql(FIRST).execute(&mut conn).await.expect("host-applied migration");
    sqlx::raw_sql("INSERT INTO public.directus_users VALUES (gen_random_uuid(), 'h')")
        .execute(&mut conn)
        .await
        .expect("account");
    let (ok, out, err) = migrate(&fx, "om_schema_adopt", None);
    assert!(ok, "{err}");
    assert!(out.contains("recorded 0001_one.sql") && out.contains("applied 0003_three.sql"));
    assert!(!out.contains("Invite Code"), "an account exists, so no invite");
}

#[tokio::test]
async fn existing_database_missing_baseline_tables_is_refused() {
    let fx = fixture("missing").await;
    create_database("om_schema_missing").await;
    sqlx::raw_sql("CREATE TABLE public.directus_users (id uuid PRIMARY KEY, hashed_email text)")
        .execute(&mut connect("om_schema_missing").await)
        .await
        .expect("partial");
    let (ok, _, err) = migrate(&fx, "om_schema_missing", None);
    assert!(!ok && err.contains("lacks baseline tables: invite_codes"), "{err}");
}
