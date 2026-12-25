//! A scratch PostgreSQL database with the shipped schema and every migration.
//!
//! Uses `OPENMATES_TEST_POSTGRES_BASE` or installs a sandbox-local PostgreSQL.

use std::{path::PathBuf, process::Command, sync::OnceLock};

use sqlx::{Connection, PgConnection};

/// Tests of one binary run in parallel; PostgreSQL is installed only once.
static BASE: OnceLock<String> = OnceLock::new();
/// Roles belong to the whole server, so only one schema is built at a time.
static BUILD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn shell(script: &str) {
    let status = Command::new("bash")
        .arg("-c")
        .arg(script)
        .status()
        .expect("bash");
    assert!(status.success(), "sandbox PostgreSQL setup failed");
}

/// The administrator URL without a database name.
pub fn base() -> String {
    BASE.get_or_init(sandbox_postgres).clone()
}

fn sandbox_postgres() -> String {
    std::env::var("OPENMATES_TEST_POSTGRES_BASE").unwrap_or_else(|_| {
        shell("command -v pg_lsclusters >/dev/null || (sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql >/dev/null)");
        shell("sudo service postgresql start; for i in $(seq 30); do sudo -u postgres psql -Atc 'select 1' >/dev/null 2>&1 && break; sleep 1; done");
        shell("sudo -u postgres psql -Atc \"DO \\$\\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='om_test') THEN CREATE ROLE om_test SUPERUSER LOGIN PASSWORD 'om_test'; END IF; END \\$\\$\"");
        "postgres://om_test:om_test@127.0.0.1:5432".to_owned()
    })
}

/// Runs statements that must succeed.
pub async fn execute(url: &str, sql: &str) {
    let mut connection = PgConnection::connect(url).await.expect("connect");
    sqlx::raw_sql(sql)
        .execute(&mut connection)
        .await
        .expect("setup statement");
}

/// Creates `name` from the shipped schema plus all migrations and returns its URL.
pub async fn fresh_database(base: &str, name: &str) -> String {
    let _one_at_a_time = BUILD.lock().await;
    let admin = format!("{base}/postgres");
    execute(&admin, &format!("DROP DATABASE IF EXISTS {name}")).await;
    execute(&admin, &format!("CREATE DATABASE {name}")).await;
    let url = format!("{base}/{name}");
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let output = Command::new(env!("CARGO_BIN_EXE_openmates-schema"))
        .arg("migrate")
        .args([
            root.join("schema/catalog.json"),
            root.join("schema/postgres-schema.sql"),
            root.join("migrations"),
        ])
        .env("OPENMATES_SCHEMA_DATABASE_URL", &url)
        .output()
        .expect("schema tool");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    url
}
