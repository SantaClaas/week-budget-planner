//! CLI binary that measures Rust code metrics for a repository folder using `cargo metadata` and
//! `ra_ap_syntax`, writing JSON to standard output for `scripts/metric/rust.ts`.

mod attribute;
mod closure;
mod complexity;
mod file;
mod line;
mod workspace;

use std::{
    env,
    io::{self, Write},
    path::PathBuf,
    process::ExitCode,
};

use thiserror::Error;

#[derive(Debug, Error)]
enum Error {
    #[error("usage: week-budget-planner-code-metrics <repository-folder>")]
    Usage,
    #[error(transparent)]
    Workspace(#[from] workspace::Error),
    #[error("could not write JSON output: {0}")]
    Output(#[from] serde_json::Error),
    #[error("could not flush standard output: {0}")]
    Flush(#[from] io::Error),
}

fn run() -> Result<(), Error> {
    let mut arguments = env::args_os().skip(1);
    let Some(folder) = arguments.next() else {
        return Err(Error::Usage);
    };
    if arguments.next().is_some() {
        return Err(Error::Usage);
    }

    let report = workspace::measure(&PathBuf::from(folder))?;
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &report)?;
    writeln!(stdout)?;
    stdout.flush()?;
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            let _ = writeln!(io::stderr(), "{error}");
            ExitCode::FAILURE
        }
    }
}
