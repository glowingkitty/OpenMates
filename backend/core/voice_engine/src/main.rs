//! Process entry of the voice engine; one process serves exactly one call.

use std::process::ExitCode;

fn main() -> ExitCode {
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return ExitCode::FAILURE;
    };
    let ended = runtime.block_on(openmates_voice_engine::run(
        tokio::io::stdin(),
        tokio::io::stdout(),
    ));
    // The API may keep the input open; a pending read must not hold the process.
    runtime.shutdown_background();
    if ended.is_ok() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
