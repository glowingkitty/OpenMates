//! `openmates apps electronics price-bom`: thin CLI adapter over the shared
//! core (`openmates_sdk::client::electronics_bom`). It reads the BOM file or
//! `--parts`, runs the planned `electronics.search_components` calls (logged-in
//! session via the direct app-skill route, or `--api-key` via the SDK), and
//! prints the core's table or JSON. Parsing and pricing live in the core.
use super::{CliError, CliOutput, Invocation};
use crate::client::Client;
use crate::error::Error;
use openmates_sdk::{
    client::electronics_bom::{self as core, BomError, BomPart},
    sdk::OpenMates,
};
use serde_json::Value;
use std::{future::Future, path::Path};
use tokio_util::sync::CancellationToken;

const COMMAND: &str = "apps electronics price-bom";
const ALLOWED: &[&str] = &["file", "parts", "boards", "in-stock-only"];

/// Help text of the command.
pub(super) const HELP: &str = "Electronics BOM pricing:
  openmates apps electronics price-bom --file <bom.csv> [--boards <n>] [--in-stock-only] [--json]
  openmates apps electronics price-bom --parts \"RP2350B:1,C2040:4,CH446Q\" [options]

Prices a bill of materials with the electronics.search_components skill. The
file is CSV, TSV or plain text with a header row naming a part column (a header
containing part, mpn or pn) and optional quantity and designator columns;
plain text lines are \"PART [QTY]\". Duplicate parts are merged. Quantity per
part defaults to 1 and is multiplied by --boards (default 1); unit prices are
taken from the price breaks at the total quantity.

Options:
  --file <path>        BOM file (CSV, TSV or text)
  --parts <list>       Inline parts, PART[:QTY] separated by commas
  --boards <n>         Number of boards to order for. Default: 1
  --in-stock-only      Only match parts that are in stock
  --json               Print {boards, currency, lines, totals, missing, out_of_stock}

Examples:
  openmates apps electronics price-bom --file ./bom.csv --boards 10
  openmates apps electronics price-bom --parts \"RP2350B:1,C2040:4\" --json";

/// True for the `apps electronics price-bom` command path.
pub(super) fn supported(invocation: &Invocation) -> bool {
    invocation.command_path() == COMMAND
}

fn invalid(error: BomError) -> CliError {
    CliError::Invalid(error.to_string())
}

/// Read the flags into BOM parts, the board count and the stock filter.
fn read_input(i: &Invocation) -> Result<(Vec<BomPart>, u64, bool), CliError> {
    for key in i.flags.keys() {
        if !super::handlers::GLOBALS.contains(&key.as_str()) && !ALLOWED.contains(&key.as_str()) {
            return Err(CliError::Unsupported {
                command: i.command_path(),
                reason: format!("Option --{key} is not ported for this native handler."),
            });
        }
    }
    let boards = match i.text("boards") {
        None => 1,
        Some(raw) => raw
            .trim()
            .parse::<u64>()
            .ok()
            .filter(|b| *b >= 1)
            .ok_or_else(|| {
                CliError::Invalid("--boards must be a whole number of at least 1.".into())
            })?,
    };
    let parts = match (i.text("file"), i.text("parts")) {
        (Some(_), Some(_)) => {
            return Err(CliError::Invalid(
                "Use either --file or --parts, not both.".into(),
            ));
        }
        (Some(path), None) => {
            let bytes = std::fs::read(Path::new(path))
                .map_err(|e| CliError::Invalid(format!("Cannot read {path}: {}", e.kind())))?;
            core::parse_bom(&String::from_utf8_lossy(&bytes)).map_err(invalid)?
        }
        (None, Some(parts)) => core::parse_inline(parts).map_err(invalid)?,
        (None, None) => {
            return Err(CliError::Invalid(format!(
                "Give a BOM with --file or --parts.\n\n{HELP}"
            )));
        }
    };
    Ok((parts, boards, i.boolean("in-stock-only")))
}

/// Run every planned call through `send` and render the priced report.
async fn flow<F, Fut>(i: &Invocation, mut send: F) -> Result<CliOutput, CliError>
where
    F: FnMut(Value) -> Fut,
    Fut: Future<Output = Result<Value, Error>>,
{
    let (parts, boards, in_stock) = read_input(i)?;
    let calls = core::build_skill_calls(&parts, boards, in_stock).map_err(invalid)?;
    let mut responses = Vec::with_capacity(calls.len());
    for call in calls {
        responses.push(send(call).await?);
    }
    let report = core::price_bom(&parts, boards, &responses).map_err(invalid)?;
    if i.boolean("json") {
        CliOutput::json(&report.to_json())
    } else {
        Ok(CliOutput::text(report.to_text()))
    }
}

/// Execute with the logged-in session (direct app-skill route).
pub(super) async fn execute(
    i: &Invocation,
    client: &mut Client,
    cancel: CancellationToken,
) -> Result<CliOutput, CliError> {
    if i.boolean("help") {
        return Ok(CliOutput::text(HELP));
    }
    read_input(i)?;
    if cancel.is_cancelled() {
        return Err(Error::Cancelled.into());
    }
    client.set_operation_cancel(cancel.clone());
    let admission = client.direct_app_skill_admission()?;
    let client = tokio::sync::Mutex::new(client);
    let output = flow(i, |call| {
        let client = &client;
        async move {
            client
                .lock()
                .await
                .run_direct_app_skill("electronics", "search_components", call)
                .await
        }
    })
    .await;
    admission.check(&**client.lock().await)?;
    if cancel.is_cancelled() {
        return Err(Error::Cancelled.into());
    }
    output
}

/// Execute with an API key through the SDK.
pub(super) async fn execute_key(
    i: &Invocation,
    sdk: &mut OpenMates,
) -> Result<CliOutput, CliError> {
    if i.boolean("help") {
        return Ok(CliOutput::text(HELP));
    }
    read_input(i)?;
    let sdk = &*sdk;
    flow(i, |call| async move {
        sdk.apps().electronics().search_components(call).await
    })
    .await
}

#[cfg(test)]
#[path = "electronics_bom_cmd_tests.rs"]
mod tests;
