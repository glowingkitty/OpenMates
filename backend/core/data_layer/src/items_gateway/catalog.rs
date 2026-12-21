//! Startup catalog of tables, columns, pg types, primary keys and Directus
//! `special` flags. Every SQL identifier the gateway emits comes from this
//! catalog (never from a request), so requests cannot inject identifiers.
//! Mirrors the schema Directus builds in `utils/get-schema` for admin reads.

use std::collections::HashMap;

use sqlx::{PgPool, Row};

use crate::StartupError;

/// Directus `special` handlers that change how a value is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Special {
    /// `hash`: value is returned unchanged on read.
    Hash,
    /// `conceal`: truthy values read as `**********`.
    Conceal,
    /// `cast-json`: string values are parsed as JSON.
    CastJson,
    /// `cast-boolean`: 1/'1'/true and 0/'0'/false normalise to booleans.
    CastBoolean,
    /// `cast-csv`: strings split on `,`.
    CastCsv,
    /// `uuid`: generated on create when the value is falsy.
    Uuid,
    /// `date-created`: set to the current time on create.
    DateCreated,
    /// `date-updated`: set to the current time on update.
    DateUpdated,
    /// `user-created` / `user-updated` / `role-created` / `role-updated`: need the
    /// caller's accountability, which the gateway does not have; writes refuse them.
    Accountability,
}

/// Postgres type family; decides SQL projection, filter coercion and JSON form.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    /// int2 / int4: JSON number; filter values go through JS `Number()`.
    Int,
    /// int8: the pg driver returns a string, Directus does not convert it.
    BigInt,
    /// float4 / float8: JSON number; filter values go through `Number()`.
    Float,
    /// numeric: pg driver string; filter values go through `Number()`.
    Numeric,
    /// bool.
    Bool,
    /// uuid.
    Uuid,
    /// timestamptz (Directus type `timestamp`): ISO string with `Z`.
    Timestamp,
    /// timestamp without time zone (Directus type `dateTime`).
    DateTime,
    /// date.
    Date,
    /// json / jsonb: parsed and re-serialised the way JavaScript would.
    Json,
    /// One-dimensional array types (`_text`, ...), rendered through `to_jsonb`.
    Array,
    /// text, varchar, time and any other type read as its text form.
    Text,
}

/// One column of a collection.
#[derive(Debug)]
pub(crate) struct Column {
    /// Column name as stored in Postgres.
    pub(crate) name: String,
    /// Type family.
    pub(crate) kind: Kind,
    /// Built-in pg type name used to cast bound filter values, so Postgres compares
    /// them like Directus' untyped parameters (inferred from the column type).
    pub(crate) cast: &'static str,
    /// Directus special handlers in the configured order.
    pub(crate) specials: Vec<Special>,
    /// Column may be NULL (`NOT attnotnull`), the `nullable` flag of Directus' schema.
    pub(crate) nullable: bool,
    /// Column has a default or identity, i.e. Directus' `defaultValue` is not null.
    pub(crate) has_default: bool,
    /// Generated column; Directus never requires a submitted value for these.
    pub(crate) generated: bool,
    /// Type name for `$n::type` casts of written values (adds json/jsonb to `cast`).
    pub(crate) write_cast: &'static str,
    /// Directus field type (`getLocalType`), which decides the allowed filter operators.
    pub(crate) directus_type: &'static str,
}

impl Column {
    /// Directus `isFieldNullable`: nullable, generated, or filled by a generate special.
    pub(crate) fn effectively_nullable(&self) -> bool {
        self.nullable
            || self.generated
            || self
                .specials
                .iter()
                .any(|special| matches!(special, Special::Uuid | Special::DateCreated))
    }
}

/// One exposed collection.
#[derive(Debug)]
pub(crate) struct Table {
    /// Table name in the `public` schema.
    pub(crate) name: String,
    /// Columns in table (attnum) order, which is Directus' `*` expansion order.
    pub(crate) columns: Vec<Column>,
    /// Single-column primary key, when the table has one.
    pub(crate) primary: Option<String>,
    /// Some field carries a `directus_fields.validation` rule; the write path refuses
    /// such tables because it does not evaluate arbitrary validation filters.
    pub(crate) has_validation: bool,
    /// `directus_collections.sort_field`, Directus' default sort when set.
    pub(crate) sort_field: Option<String>,
}

impl Table {
    /// Look a column up by name; `None` for names the table does not have.
    pub(crate) fn column(&self, name: &str) -> Option<&Column> {
        self.columns.iter().find(|column| column.name == name)
    }
}

/// All collections the gateway can read.
#[derive(Debug, Default)]
pub(crate) struct Catalog {
    tables: HashMap<String, Table>,
}

impl Catalog {
    /// Resolve `/items/{collection}` without exposing internal system tables.
    pub(crate) fn items_table(&self, name: &str) -> Option<&Table> {
        if name.starts_with("directus_")
            || matches!(
                name,
                "openmates_data_audit_identity" | "openmates_chat_sync_retention"
            )
        {
            return None;
        }
        // Directus' schema only holds tables with a primary key; others answer 403.
        self.tables
            .get(name)
            .filter(|table| table.primary.is_some())
    }

    /// Resolve the `/users` collection.
    pub(crate) fn users_table(&self) -> Option<&Table> {
        self.tables.get("directus_users")
    }
}

/// Map a `pg_type.typname` to its [`Kind`].
pub(crate) fn kind_for(typname: &str) -> Kind {
    match typname {
        "int2" | "int4" => Kind::Int,
        "int8" => Kind::BigInt,
        "float4" | "float8" => Kind::Float,
        "numeric" => Kind::Numeric,
        "bool" => Kind::Bool,
        "uuid" => Kind::Uuid,
        "timestamptz" => Kind::Timestamp,
        "timestamp" => Kind::DateTime,
        "date" => Kind::Date,
        "json" | "jsonb" => Kind::Json,
        name if name.starts_with('_') => Kind::Array,
        _ => Kind::Text,
    }
}

/// Directus' field type for a Postgres column, as `utils/get-local-type.js`
/// derives it: field specials first, then `format_type(atttypid, NULL)` (cut at
/// the first `(`) through the Postgres part of `localTypeMap`. Types it does
/// not list, including every array type except `_varchar`, are `unknown`.
pub(crate) fn directus_type(data_type: &str, special: &str) -> &'static str {
    let specials: Vec<&str> = special.split(',').map(str::trim).collect();
    let has = |name: &str| specials.contains(&name);
    if has("cast-json") {
        return "json";
    }
    if has("hash") {
        return "hash";
    }
    if has("cast-csv") {
        return "csv";
    }
    if has("uuid") || has("file") {
        return "uuid";
    }
    if has("cast-timestamp") {
        return "timestamp";
    }
    if has("cast-datetime") {
        return "dateTime";
    }
    match data_type
        .to_lowercase()
        .split('(')
        .next()
        .unwrap_or_default()
    {
        "boolean" | "bool" => "boolean",
        "smallint" | "integer" | "int" | "int2" | "int4" | "int8" | "serial" | "serial4"
        | "serial8" | "numeric" => "integer",
        "bigint" | "bigserial" => "bigInteger",
        "text" | "citext" => "text",
        "character varying" | "character" | "varchar" | "char" | "bpchar" | "interval"
        | "_varchar" => "string",
        "date" => "date",
        "timestamp with time zone" | "timestamptz" | "timestamp" => "timestamp",
        "timestamp without time zone" => "dateTime",
        "time" | "timetz" | "time with time zone" | "time without time zone" => "time",
        "real" | "double precision" | "float" | "double" | "float4" | "float8" => "float",
        "decimal" => "decimal",
        "json" | "jsonb" => "json",
        "uuid" => "uuid",
        "geometry" => "geometry",
        _ => "unknown",
    }
}

/// The special list `directus_type` reads: the stored `directus_fields.special`,
/// or for `directus_users` system fields (not in `directus_fields`) the names of
/// the specials the catalog assigned from Directus' system data.
fn special_names(raw: &str, specials: &[Special]) -> String {
    if !raw.is_empty() {
        return raw.to_owned();
    }
    specials
        .iter()
        .filter_map(|special| match special {
            Special::Hash => Some("hash"),
            Special::Conceal => Some("conceal"),
            Special::CastJson => Some("cast-json"),
            Special::CastCsv => Some("cast-csv"),
            Special::Uuid => Some("uuid"),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join(",")
}

/// Built-in type names that are safe to use in `$n::type` casts.
fn cast_for(typname: &str) -> &'static str {
    const BUILTIN: [&str; 18] = [
        "text",
        "varchar",
        "bpchar",
        "name",
        "time",
        "timetz",
        "int2",
        "int4",
        "int8",
        "float4",
        "float8",
        "numeric",
        "bool",
        "uuid",
        "timestamptz",
        "timestamp",
        "date",
        "citext",
    ];
    BUILTIN
        .iter()
        .find(|name| **name == typname && **name != "citext")
        .copied()
        .unwrap_or("text")
}

/// Cast used when writing a value of this pg type (`cast_for` plus json/jsonb).
fn write_cast_for(typname: &str) -> &'static str {
    match typname {
        "json" => "json",
        "jsonb" => "jsonb",
        other => cast_for(other),
    }
}

fn parse_special(name: &str) -> Option<Special> {
    match name.trim() {
        "hash" => Some(Special::Hash),
        "conceal" => Some(Special::Conceal),
        "cast-json" => Some(Special::CastJson),
        "cast-boolean" => Some(Special::CastBoolean),
        "cast-csv" => Some(Special::CastCsv),
        "uuid" => Some(Special::Uuid),
        "date-created" => Some(Special::DateCreated),
        "date-updated" => Some(Special::DateUpdated),
        "user-created" | "user-updated" | "role-created" | "role-updated" => {
            Some(Special::Accountability)
        }
        _ => None,
    }
}

/// Directus system fields of `directus_users` (not stored in `directus_fields`).
fn system_user_specials(field: &str) -> &'static [Special] {
    match field {
        "password" => &[Special::Hash, Special::Conceal],
        "tfa_secret" | "auth_data" | "token" => &[Special::Conceal],
        "tags" => &[Special::CastJson],
        "email_notifications" => &[Special::CastBoolean],
        _ => &[],
    }
}

/// Load the catalog once at startup.
///
/// # Errors
/// [`StartupError::Database`] when the gateway role cannot read the catalog.
pub(crate) async fn load(pool: &PgPool) -> Result<Catalog, StartupError> {
    let columns = sqlx::query(
        "SELECT c.relname::text AS rel, a.attname::text AS col, t.typname::text AS typ,
                format_type(a.atttypid, NULL) AS data_type,
                NOT a.attnotnull AS nullable,
                -- Directus' parseDefaultValue: text before the first `::`, trimmed,
                -- `null` in any case is no default, so the column stays required.
                ((a.atthasdef
                  AND lower(btrim(split_part(pg_get_expr(d.adbin, d.adrelid), '::', 1))) <> 'null')
                 OR a.attidentity <> '') AS has_default,
                (a.attgenerated <> '') AS generated
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
         LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
         ORDER BY c.relname, a.attnum",
    )
    .fetch_all(pool)
    .await
    .map_err(|_| StartupError::Database)?;
    let keys = sqlx::query(
        "SELECT c.relname::text AS rel, a.attname::text AS col
         FROM pg_catalog.pg_index i
         JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
         WHERE i.indisprimary AND n.nspname = 'public' AND i.indnatts = 1",
    )
    .fetch_all(pool)
    .await
    .map_err(|_| StartupError::Database)?;
    let fields = sqlx::query(
        "SELECT collection::text AS rel, field::text AS col, special::text AS special
         FROM public.directus_fields WHERE special IS NOT NULL",
    )
    .fetch_all(pool)
    .await
    .map_err(|_| StartupError::Database)?;

    let validated = sqlx::query(
        "SELECT DISTINCT collection::text AS rel FROM public.directus_fields
         WHERE validation IS NOT NULL AND validation::text NOT IN ('{}', 'null')",
    )
    .fetch_all(pool)
    .await
    .map_err(|_| StartupError::Database)?;
    let validated: Vec<String> = validated
        .iter()
        .filter_map(|row| row.try_get("rel").ok())
        .collect();

    // Sort fields of registered collections. Registration is optional: Directus'
    // getSchema builds collections from every introspected table with a primary key,
    // directus_collections only adds metadata (an earlier "unregistered = 403" rule
    // came from a Directus whose cached schema predated those tables).
    let registered = sqlx::query("SELECT collection::text AS rel, sort_field::text AS sort_field FROM public.directus_collections")
        .fetch_all(pool)
        .await
        .map_err(|_| StartupError::Database)?;
    let mut sort_fields: HashMap<String, Option<String>> = HashMap::new();
    for row in &registered {
        let rel: String = row.try_get("rel").map_err(|_| StartupError::Database)?;
        let sort_field: Option<String> = row
            .try_get("sort_field")
            .map_err(|_| StartupError::Database)?;
        sort_fields.insert(rel, sort_field.filter(|name| !name.is_empty()));
    }

    let mut specials: HashMap<(String, String), Vec<Special>> = HashMap::new();
    let mut raw_specials: HashMap<(String, String), String> = HashMap::new();
    for row in &fields {
        let (rel, col, raw): (String, String, String) = (
            row.try_get("rel").map_err(|_| StartupError::Database)?,
            row.try_get("col").map_err(|_| StartupError::Database)?,
            row.try_get("special").map_err(|_| StartupError::Database)?,
        );
        specials.insert(
            (rel.clone(), col.clone()),
            raw.split(',').filter_map(parse_special).collect(),
        );
        raw_specials.insert((rel, col), raw);
    }
    let mut catalog = Catalog::default();
    for row in &columns {
        let rel: String = row.try_get("rel").map_err(|_| StartupError::Database)?;
        if rel.starts_with("directus_") && rel != "directus_users" {
            continue;
        }
        // getSchema skips names with a space; DB_EXCLUDE_TABLES defaults to these two.
        if rel.contains(' ') || rel == "spatial_ref_sys" || rel == "sysdiagrams" {
            continue;
        }
        let name: String = row.try_get("col").map_err(|_| StartupError::Database)?;
        let typ: String = row.try_get("typ").map_err(|_| StartupError::Database)?;
        let data_type: String = row
            .try_get("data_type")
            .map_err(|_| StartupError::Database)?;
        let raw_special = raw_specials
            .get(&(rel.clone(), name.clone()))
            .cloned()
            .unwrap_or_default();
        let mut column_specials = specials
            .remove(&(rel.clone(), name.clone()))
            .unwrap_or_default();
        if rel == "directus_users" && column_specials.is_empty() {
            column_specials = system_user_specials(&name).to_vec();
        }
        let rel_name = rel.clone();
        let sort_field = sort_fields.get(&rel).cloned().flatten();
        let table = catalog.tables.entry(rel.clone()).or_insert_with(|| Table {
            name: rel,
            columns: Vec::new(),
            primary: None,
            has_validation: validated.contains(&rel_name),
            sort_field,
        });
        let local_type = directus_type(&data_type, &special_names(&raw_special, &column_specials));
        table.columns.push(Column {
            name,
            kind: kind_for(&typ),
            cast: cast_for(&typ),
            specials: column_specials,
            nullable: row
                .try_get("nullable")
                .map_err(|_| StartupError::Database)?,
            has_default: row
                .try_get("has_default")
                .map_err(|_| StartupError::Database)?,
            generated: row
                .try_get("generated")
                .map_err(|_| StartupError::Database)?,
            write_cast: write_cast_for(&typ),
            directus_type: local_type,
        });
    }
    for row in &keys {
        let rel: String = row.try_get("rel").map_err(|_| StartupError::Database)?;
        let col: String = row.try_get("col").map_err(|_| StartupError::Database)?;
        if let Some(table) = catalog.tables.get_mut(&rel) {
            table.primary = Some(col);
        }
    }
    Ok(catalog)
}
